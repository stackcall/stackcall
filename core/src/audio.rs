use anyhow::{Context, Result};
use livekit::{
    options::{AudioEncoding, TrackPublishOptions},
    prelude::*,
    webrtc::{
        audio_frame::AudioFrame,
        audio_source::{AudioSourceOptions, RtcAudioSource, native::NativeAudioSource},
    },
};
use std::{
    borrow::Cow,
    collections::VecDeque,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{runtime::Handle, task::JoinHandle};
use wasapi::{AudioClient, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

pub const RATE: u32 = 48_000;
pub const CHANNELS: u32 = 2;
const FRAMES: u32 = RATE / 100;
const CHUNK_BYTES: usize = (FRAMES * CHANNELS * 2) as usize;

#[cfg(test)]
#[test]
fn replay_selects_only_a_unique_match_for_the_live_microphone() {
    let inputs = [("Padrão".into(), 1), ("Headset USB".into(), 2)];
    assert_eq!(
        select_microphone(" Headset USB ", inputs.clone()).unwrap(),
        2
    );
    assert!(select_microphone("", inputs.clone()).is_err());
    assert!(select_microphone("Desconhecido", inputs).is_err());
    let duplicates = [("Headset USB".into(), 2), ("Headset USB".into(), 3)];
    assert!(select_microphone("Headset USB", duplicates).is_err());
}

#[cfg(test)]
#[tokio::test]
async fn failed_game_audio_worker_is_stopped_once() {
    let (report, reported) = tokio::sync::oneshot::channel();
    let mut worker = Worker {
        task: Some(tokio::spawn(async move {
            let _ = report.send(());
            anyhow::bail!("WASAPI failed")
        })),
        ..Worker::default()
    };
    reported.await.unwrap();

    let error = worker.check().await.unwrap_err();
    assert_eq!(error.to_string(), "WASAPI failed");
    assert!(worker.stopping.load(Ordering::Relaxed));
    assert!(worker.task.is_none());
    assert!(worker.check().await.is_ok());
}

#[derive(Clone)]
pub enum Target {
    Process { pid: u32, include: bool },
    Microphone(String),
}

fn select_microphone<T>(label: &str, inputs: impl IntoIterator<Item = (String, T)>) -> Result<T> {
    let label = label.trim();
    anyhow::ensure!(
        !label.is_empty(),
        "A entrada usada na voz não foi identificada."
    );
    let mut matching = inputs.into_iter().filter(|(name, _)| name.trim() == label);
    let (_, input) = matching
        .next()
        .context("A entrada usada na voz não está disponível no Windows.")?;
    anyhow::ensure!(
        matching.next().is_none(),
        "Há mais de uma entrada com o nome do microfone usado na voz."
    );
    Ok(input)
}

#[derive(Default)]
pub struct Worker {
    stopping: Arc<AtomicBool>,
    task: Option<JoinHandle<Result<()>>>,
    publication: Option<(LocalParticipant, LocalAudioTrack)>,
}

impl Worker {
    pub async fn start(
        room: &Room,
        target: Target,
        recorder: crate::replay::Recorder,
    ) -> Result<Self> {
        let source = NativeAudioSource::new(AudioSourceOptions::default(), RATE, CHANNELS, 40);
        let track = LocalAudioTrack::create_audio_track(
            "game audio",
            RtcAudioSource::Native(source.clone()),
        );
        let participant = room.local_participant();
        participant
            .publish_track(
                LocalTrack::Audio(track.clone()),
                TrackPublishOptions {
                    source: TrackSource::ScreenshareAudio,
                    stream: "screen".into(),
                    audio_encoding: Some(AudioEncoding {
                        max_bitrate: 96_000,
                    }),
                    dtx: false,
                    ..Default::default()
                },
            )
            .await?;
        let runtime = Handle::current();
        let mut worker = Self::default();
        let stopping = worker.stopping.clone();
        worker.publication = Some((participant, track));
        worker.task = Some(tokio::task::spawn_blocking(move || {
            capture(
                target,
                || stopping.load(Ordering::Relaxed),
                |at, data| {
                    if recorder.active() {
                        recorder.audio(0, at, data.clone());
                    }
                    runtime.block_on(async {
                        tokio::time::timeout(
                            Duration::from_secs(1),
                            source.capture_frame(&AudioFrame {
                                data: Cow::Owned(data),
                                sample_rate: RATE,
                                num_channels: CHANNELS,
                                samples_per_channel: FRAMES,
                            }),
                        )
                        .await??;
                        Ok(())
                    })
                },
            )
            .context("WASAPI process loopback")
        }));
        Ok(worker)
    }

    pub async fn check(&mut self) -> Result<()> {
        if self.task.as_ref().is_some_and(|task| task.is_finished()) {
            self.stop().await?;
            anyhow::bail!("A captura do som do jogo terminou antes do encerramento.");
        }
        Ok(())
    }

    pub async fn stop(&mut self) -> Result<()> {
        self.stopping.store(true, Ordering::Relaxed);
        let result = match self.task.take() {
            Some(task) => task
                .await
                .map_err(anyhow::Error::from)
                .and_then(|result| result),
            None => Ok(()),
        };
        if let Some((participant, track)) = self.publication.take() {
            track.mute();
            if let Err(error) = participant.unpublish_track(&track.sid()).await {
                eprintln!("Encerrar faixa de áudio do jogo: {error:#}");
            }
        }
        result
    }
}

pub fn capture(
    target: Target,
    stopping: impl Fn() -> bool,
    mut consume: impl FnMut(Instant, Vec<i16>) -> Result<()>,
) -> Result<()> {
    wasapi::initialize_mta().ok()?;
    let result = (|| {
        let mut client = match target {
            Target::Process { pid, include } => {
                AudioClient::new_application_loopback_client(pid, include)?
            }
            Target::Microphone(ref name) => {
                let inputs = DeviceEnumerator::new()?.get_device_collection(Direction::Capture)?;
                let endpoints = (0..inputs.get_nbr_devices()?)
                    .map(|index| {
                        let input = inputs.get_device_at_index(index)?;
                        Ok((input.get_friendlyname()?, input))
                    })
                    .collect::<Result<Vec<_>>>()?;
                select_microphone(name, endpoints)?.get_iaudioclient()?
            }
        };
        let format = WaveFormat::new(
            16,
            16,
            SampleType::Int,
            RATE as usize,
            CHANNELS as usize,
            None,
        );
        client.initialize_client(
            &format,
            Direction::Capture,
            StreamMode::EventsShared {
                autoconvert: true,
                buffer_duration_hns: 0,
            },
            None,
        )?;
        let reader = client.get_audiocaptureclient()?;
        let event = client.set_get_eventhandle()?;
        let mut bytes = VecDeque::new();
        client.start_stream()?;
        let result = (|| {
            while !stopping() {
                while reader.get_next_packet_size()?.unwrap_or(0) > 0 {
                    reader.read_from_device_to_deque(&mut bytes)?;
                }
                let now = Instant::now();
                while bytes.len() >= CHUNK_BYTES && !stopping() {
                    let (samples, _) = bytes.make_contiguous()[..CHUNK_BYTES].as_chunks::<2>();
                    let data = samples.iter().copied().map(i16::from_le_bytes).collect();
                    let pending =
                        Duration::from_micros((bytes.len() as u64 * 10_000) / CHUNK_BYTES as u64);
                    bytes.drain(..CHUNK_BYTES);
                    consume(now.checked_sub(pending).unwrap_or(now), data)?;
                }
                let _ = event.wait_for_event(20);
            }
            Ok::<_, anyhow::Error>(())
        })();
        let stop = client.stop_stream();
        result?;
        stop?;
        Ok::<_, anyhow::Error>(())
    })();
    wasapi::deinitialize();
    result
}
