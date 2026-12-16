use crate::media::{self, Frame as AvFrame, Picture, Scaler};
use crate::{
    audio::{self, Target as AudioTarget},
    cli::{Codec, Publish, Resolution, Source, bits_per_second},
    encoder, gpu, replay,
};
use anyhow::{Context as _, Result, ensure};
use livekit::{
    options::{TrackPublishOptions, VideoCodec, VideoEncoderBackend, VideoEncoding},
    prelude::*,
    webrtc::{
        stats::RtcStats,
        video_frame::{EncodedFrameType, EncodedVideoCodec, EncodedVideoFrame},
        video_source::{RtcVideoSource, VideoResolution, native::NativeVideoSource},
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    io::{BufRead, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};
use windows_capture::{
    capture::{CaptureControl, Context, GraphicsCaptureApiHandler},
    frame::Frame,
    graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl},
    monitor::Monitor,
    settings::*,
    window::Window,
};

type Control = CaptureControl<Capture, anyhow::Error>;
type MonitorInventory = fn() -> Result<Vec<(Monitor, Option<String>)>>;
const DISPLAY_SOURCE_RESELECT: &str =
    "DISPLAY_SOURCE_RESELECT: Atualize a lista de fontes e escolha a tela novamente.";
const LIGHT_TRACK: &str = "screen-low";

#[derive(Clone)]
struct Setup {
    args: Publish,
    window: Option<Window>,
    monitor_inventory: MonitorInventory,
    size: (u32, u32),
    source: NativeVideoSource,
    stats: Arc<Mutex<Stats>>,
    requests: Arc<Requests>,
    tuning: encoder::Tuning,
    recorder: Option<replay::Recorder>,
}

#[derive(Default)]
struct Requests {
    kbps: AtomicU32,
    keyframe: AtomicBool,
    network: AtomicU8,
    rtc_target_bps: AtomicU64,
}

const NETWORK_OFF: u8 = 0;
const NETWORK_KEY: u8 = 1;
const NETWORK_ACTIVE: u8 = 2;

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Stop,
    Pause,
    Resume,
    Bitrate {
        kbps: u32,
    },
    Keyframe,
    Replay {
        segundos: Option<u32>,
    },
    Microphone {
        ativo: bool,
        dispositivo: Option<String>,
    },
    Light {
        participante: String,
        assistir: bool,
    },
    Diagnostic {
        pedido: String,
    },
    Clip,
}

fn stop_capture(control: Control) -> Result<()> {
    if control.is_finished() {
        control.wait()
    } else {
        control.stop()
    }
    .map_err(|err| anyhow::anyhow!("Falha na captura ou na codificação: {err:?}"))
}

fn stdin_commands() -> tokio::sync::mpsc::Receiver<Command> {
    let (tx, rx) = tokio::sync::mpsc::channel(16);
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            match serde_json::from_str(&line) {
                Ok(command) => {
                    let stop = matches!(command, Command::Stop);
                    if tx.blocking_send(command).is_err() || stop {
                        break;
                    }
                }
                Err(_) => eprintln!("Comando de transmissão inválido."),
            }
        }
    });
    rx
}

fn keep_game_audio<T>(result: Result<T>, notify: impl FnOnce(serde_json::Value)) -> Option<T> {
    match result {
        Ok(audio) => Some(audio),
        Err(error) => {
            eprintln!("Som do jogo indisponível: {error:#}");
            notify(serde_json::json!({"event": "audio_unavailable"}));
            None
        }
    }
}

#[cfg(test)]
#[test]
fn optional_game_audio_failure_is_a_warning() {
    let mut notices = Vec::new();
    let audio = keep_game_audio(Ok(42), |event| notices.push(event));
    assert_eq!(audio, Some(42));
    assert!(notices.is_empty());
    let audio = keep_game_audio::<u8>(Err(anyhow::anyhow!("WASAPI failed")), |event| {
        notices.push(event)
    });
    assert_eq!(audio, None);
    assert_eq!(notices, [serde_json::json!({"event": "audio_unavailable"})]);
}

#[derive(Default)]
struct Stats {
    captured: u64,
    encoded: u64,
    accepted: u64,
    dropped: u64,
    bytes: u64,
    latency: Vec<f64>,
    nvenc: bool,
    encoder: Option<&'static str>,
    cpu_path: bool,
    adapter: Option<String>,
    applied_kbps: Option<u32>,
}

impl Stats {
    fn take_window(&mut self) -> Self {
        let window = std::mem::take(self);
        self.nvenc = window.nvenc;
        self.encoder = window.encoder;
        self.cpu_path = window.cpu_path;
        self.adapter.clone_from(&window.adapter);
        self.applied_kbps = window.applied_kbps;
        window
    }
}

#[derive(Default)]
struct Diagnostic {
    pedido: String,
    primed: bool,
    last_rtp: Option<RtpCounter>,
    samples: Vec<Value>,
}

struct RtpCounter {
    sid: TrackSid,
    stream: String,
    bytes: u64,
    at: Instant,
}

impl Diagnostic {
    fn record(&mut self, mut sample: Value, rtp: Option<RtpCounter>) -> bool {
        let previous = std::mem::replace(&mut self.last_rtp, rtp);
        if !std::mem::replace(&mut self.primed, true) {
            return false;
        }
        let kbps = previous
            .as_ref()
            .zip(self.last_rtp.as_ref())
            .and_then(|(first, last)| {
                let elapsed = last.at.saturating_duration_since(first.at).as_secs_f64();
                if first.sid != last.sid || first.stream != last.stream || elapsed == 0.0 {
                    return None;
                }
                Some(last.bytes.checked_sub(first.bytes)? as f64 * 0.008 / elapsed)
            });
        sample["kbps_rtp"] = json!(kbps);
        self.samples.push(sample);
        self.samples.len() == 5
    }
}

async fn rtp_counter(track: &LocalVideoTrack) -> Option<RtpCounter> {
    let sid = track.sid();
    let stats = tokio::time::timeout(Duration::from_millis(250), track.get_stats())
        .await
        .ok()?
        .ok()?;
    if sid != track.sid() {
        return None;
    }
    // The Original has one encoding. Keep its counter identity private to detect resets.
    stats.into_iter().find_map(|stat| match stat {
        RtcStats::OutboundRtp(out) if out.stream.kind == "video" => Some(RtpCounter {
            sid: sid.clone(),
            stream: out.rtc.id,
            bytes: out.sent.bytes_sent,
            at: Instant::now(),
        }),
        _ => None,
    })
}

fn diagnostic_error(pedido: String, motivo: &'static str) {
    emit(json!({"event":"diagnostico_erro", "pedido":pedido, "motivo":motivo}));
}

fn valid_diagnostic_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn utc_millis() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
#[test]
fn diagnostic_collects_five_full_windows_and_skips_invalid_rtp_deltas() {
    let mut report = Diagnostic::default();
    let start = Instant::now();
    let point = |sid: &str, stream: &str, bytes, seconds| RtpCounter {
        sid: TrackSid::try_from(sid.to_owned()).unwrap(),
        stream: stream.into(),
        bytes,
        at: start + Duration::from_secs(seconds),
    };
    assert!(!report.record(json!({}), Some(point("TR_1", "S1", 1000, 0))));
    assert!(report.samples.is_empty());
    assert!(!report.record(json!({"fps_sdk": 40}), Some(point("TR_1", "S1", 2000, 2))));
    assert!(!report.record(json!({}), Some(point("TR_1", "S1", 1000, 4))));
    assert!(!report.record(json!({}), Some(point("TR_2", "S2", 3000, 6))));
    assert!(!report.record(json!({}), None));
    assert!(report.record(json!({}), Some(point("TR_2", "S2", 3500, 10))));
    assert_eq!(report.samples[0]["kbps_rtp"], 4.0);
    assert_eq!(report.samples[0]["fps_sdk"], 40);
    assert!(
        report.samples[1..]
            .iter()
            .all(|row| row["kbps_rtp"].is_null())
    );
    assert!(valid_diagnostic_id("68bf57ee-44ac-47c0-a3ca-716bb4429670"));
    assert!(!valid_diagnostic_id("https://stackcall.test/path"));
}

struct Capture {
    setup: Setup,
    session: Option<Session>,
    first_timestamp: Option<(i64, Instant)>,
    freeze_clock: FreezeClock,
    last_key_request: Option<i64>,
    next_frame_deadline: Option<u128>,
    kbps: u32,
    limit_kbps: u32,
    pending_kbps: Option<(u32, Instant)>,
    last_bitrate_change: Instant,
    qsv_reset_supported: bool,
}

struct Session {
    name: &'static str,
    encoder: encoder::Session,
    kbps: u32,
    conversion: Conversion,
    input_size: (u32, u32),
    /// Fill the output (screens and fullscreen games) instead of keeping the aspect ratio.
    fill: bool,
    pending: BTreeMap<i64, (i64, Option<Instant>, Instant)>,
    last_picture: Option<AvFrame>,
}

impl Session {
    fn submit(
        &mut self,
        picture: &mut AvFrame,
        timestamp_us: i64,
        captured_at: Option<Instant>,
        key: bool,
    ) -> Result<()> {
        let pts = timestamp_us * 9 / 100;
        picture.raw_mut().pts = pts;
        picture.raw_mut().pict_type = if key {
            Picture::AV_PICTURE_TYPE_I
        } else {
            Picture::AV_PICTURE_TYPE_NONE
        };
        self.pending
            .insert(pts, (timestamp_us, captured_at, Instant::now()));
        self.encoder.send_frame(picture)
    }
}

#[derive(Default)]
struct FreezeClock {
    last_timestamp_us: Option<i64>,
    last_repeat: Option<Instant>,
}

impl FreezeClock {
    fn timestamp(&mut self, capture_us: i64) -> i64 {
        // WebRTC compares capture timestamps at millisecond precision.
        let timestamp_us = self
            .last_timestamp_us
            .map_or(capture_us, |last| capture_us.max(last + 1_000));
        self.last_timestamp_us = Some(timestamp_us);
        timestamp_us
    }

    fn repeat(&mut self, (origin_us, origin): (i64, Instant), now: Instant) -> Option<(i64, bool)> {
        if self
            .last_repeat
            .is_some_and(|last| now - last < Duration::from_secs(1))
        {
            return None;
        }
        let first = self.last_repeat.replace(now).is_none();
        let capture_us = origin_us + (now - origin).as_micros() as i64;
        Some((self.timestamp(capture_us), first))
    }

    fn resume(&mut self) -> bool {
        self.last_repeat.take().is_some()
    }
}

#[derive(Default)]
struct Conversion {
    gpu: Option<gpu::Converter>,
    scaler: Option<Scaler>,
}

fn start_capture(setup: Setup) -> Result<Option<Control>> {
    fn start<T: TryInto<GraphicsCaptureItemType> + Copy + Send + 'static>(
        target: T,
        monitor: Option<Monitor>,
        setup: Setup,
    ) -> Result<Control> {
        let interval = if setup.args.limit_capture_fps
            && GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false)
        {
            let refresh = monitor.and_then(|monitor| monitor.refresh_rate().ok());
            MinimumUpdateIntervalSettings::Custom(Duration::from_micros(capture_interval_us(
                setup.args.fps,
                refresh,
            )))
        } else {
            MinimumUpdateIntervalSettings::Default
        };
        let settings = |border| {
            Settings::new(
                target,
                CursorCaptureSettings::Default,
                border,
                SecondaryWindowSettings::Default,
                interval,
                DirtyRegionSettings::Default,
                ColorFormat::Bgra8,
                setup.clone(),
            )
        };
        // The app shows "no ar" and a red dot in the tray; the yellow Windows border bothered streamers.
        if GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false) {
            match Capture::start_free_threaded(settings(DrawBorderSettings::WithoutBorder)) {
                Ok(control) => return Ok(control),
                // Windows 10 and some builds refuse it to unpackaged apps: keep the system border.
                Err(err) => {
                    eprintln!("Captura sem borda recusada, usando a borda do Windows: {err:?}")
                }
            }
        }
        Capture::start_free_threaded(settings(DrawBorderSettings::Default))
            .map_err(|err| anyhow::anyhow!("{err:?}"))
    }

    if matches!(setup.args.source, Source::Display(_)) {
        let Some(monitor) = current_monitor(&setup) else {
            return Ok(None);
        };
        start(monitor, Some(monitor), setup).map(Some)
    } else {
        let window = resolve_window(&setup.args.source)?;
        start(window, window.monitor(), setup).map(Some)
    }
}

enum CaptureTarget {
    Window(Window),
    Monitor(Monitor),
}

fn resolve_window(source: &Source) -> Result<Window> {
    Ok(match source {
        Source::Window(title) => Window::from_name(title)?,
        Source::Pid(pid) => Window::enumerate()?
            .into_iter()
            .find(|window| window.process_id().ok() == Some(*pid))
            .context("no capturable window for this PID")?,
        Source::WindowHandle { handle, pid } => {
            let window = Window::from_raw_hwnd(*handle as *mut _);
            ensure!(
                window.is_valid() && window.process_id().ok() == Some(*pid),
                "A janela escolhida foi fechada."
            );
            window
        }
        _ => anyhow::bail!("A fonte escolhida não é uma janela."),
    })
}

fn monitor_with_key<T: Copy>(inventory: &[(T, Option<String>)], key: &str) -> Option<T> {
    let mut matching = inventory
        .iter()
        .filter(|(_, id)| id.as_deref() == Some(key));
    let (monitor, _) = matching.next()?;
    matching.next().is_none().then_some(*monitor)
}

fn bind_monitor(
    source: &Source,
    inventory: &[(Monitor, Option<String>)],
) -> Option<(Monitor, String)> {
    let key = match source {
        Source::Display(key) => key,
        Source::Monitor(index) => inventory.get(*index)?.1.as_ref()?,
        Source::MonitorHandle(handle) => inventory
            .iter()
            .find(|(monitor, _)| monitor.as_raw_hmonitor() as usize == *handle)?
            .1
            .as_ref()?,
        _ => return None,
    };
    Some((monitor_with_key(inventory, key)?, key.clone()))
}

fn current_monitor(setup: &Setup) -> Option<Monitor> {
    let Source::Display(key) = &setup.args.source else {
        return None;
    };
    monitor_with_key(&(setup.monitor_inventory)().ok()?, key)
}

fn monitor_signature(setup: &Setup) -> Option<(usize, u32, u32)> {
    let monitor = current_monitor(setup)?;
    Some((
        monitor.as_raw_hmonitor() as usize,
        monitor.width().ok()?,
        monitor.height().ok()?,
    ))
}

fn capture_should_run(available: bool, paused: bool, recording: bool, keep_frozen: bool) -> bool {
    available && (!paused || recording || keep_frozen)
}

#[cfg(test)]
#[test]
fn removed_display_can_resume_only_on_the_same_identity() {
    let selected = "selected";
    assert_eq!(
        monitor_with_key(&[(11, Some(selected.into()))], selected),
        Some(11)
    );
    let absent = [(11, Some("other".into())), (12, None)];
    assert_eq!(monitor_with_key(&absent, selected), None);
    assert!(!capture_should_run(false, false, true, true));
    let returned = [(11, Some("other".into())), (22, Some(selected.into()))];
    assert_eq!(monitor_with_key(&returned, selected), Some(22));
    assert!(capture_should_run(true, false, false, false));
    assert!(!capture_should_run(true, true, false, false));
    let ambiguous = [(22, Some(selected.into())), (23, Some(selected.into()))];
    assert_eq!(monitor_with_key(&ambiguous, selected), None);
}

/// Screens fill the stream exactly like the monitor shows them; a game in fullscreen does too,
/// even at 1280×960 stretched by the monitor. Only a window smaller than its screen keeps its shape.
fn fills_screen(window: Option<Window>, frame: (u32, u32)) -> bool {
    window.is_none_or(|window| {
        window
            .monitor()
            .and_then(|monitor| Some((monitor.width().ok()?, monitor.height().ok()?)))
            .is_some_and(|screen| {
                screen.0.abs_diff(frame.0) <= 16 && screen.1.abs_diff(frame.1) <= 16
            })
    })
}

fn window_minimized(window: Option<Window>) -> bool {
    use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::IsIconic};
    window.is_some_and(|window| unsafe { IsIconic(HWND(window.as_raw_hwnd())).as_bool() })
}

fn local_dimensions(target: &CaptureTarget, preset: (u32, u32)) -> Result<(u32, u32)> {
    let (width, height) = match target {
        CaptureTarget::Monitor(monitor) => (monitor.width()?, monitor.height()?),
        CaptureTarget::Window(window) => (
            window.width()?.max(0) as u32,
            window.height()?.max(0) as u32,
        ),
    };
    ensure!(
        width >= 2 && height >= 2,
        "A fonte do replay não tem uma área visível."
    );
    let scale = (f64::from(preset.0) / f64::from(width))
        .min(f64::from(preset.1) / f64::from(height))
        .min(1.0);
    Ok((
        ((f64::from(width) * scale) as u32).max(2) & !1,
        ((f64::from(height) * scale) as u32).max(2) & !1,
    ))
}

async fn publish_video(room: &Room, setup: &Setup, name: &str) -> Result<LocalVideoTrack> {
    let video_codec = match setup.args.codec {
        Codec::H264 => VideoCodec::H264,
        Codec::Av1 => VideoCodec::AV1,
    };
    let track =
        LocalVideoTrack::create_video_track(name, RtcVideoSource::Native(setup.source.clone()));
    room.local_participant()
        .publish_track(
            LocalTrack::Video(track.clone()),
            TrackPublishOptions {
                source: TrackSource::Screenshare,
                stream: "screen".into(),
                video_codec,
                video_encoder: VideoEncoderBackend::PreEncoded,
                video_encoding: Some(VideoEncoding {
                    max_bitrate: bits_per_second(setup.args.bitrate) as u64,
                    max_framerate: f64::from(setup.args.fps),
                }),
                simulcast: false,
                ..Default::default()
            },
        )
        .await?;
    Ok(track)
}

fn capture_interval_us(fps: u32, refresh: Option<u32>) -> u64 {
    let nominal = 900_000 / u64::from(fps);
    refresh.filter(|&hz| hz >= fps).map_or(nominal, |hz| {
        // Round down to a whole number of refreshes so 144 Hz can feed a 60 fps stream.
        nominal.min(950_000 * u64::from(hz / fps) / u64::from(hz))
    })
}

fn frame_due(next_deadline: &mut Option<u128>, elapsed_us: u64, fps: u32) -> Option<u64> {
    const PERIOD: u128 = 1_000_000;
    let frame_at = u128::from(elapsed_us) * u128::from(fps);
    let Some(deadline) = *next_deadline else {
        *next_deadline = Some(frame_at + PERIOD / 2);
        return Some(0);
    };
    let missed = frame_at.checked_sub(deadline)? / PERIOD;
    *next_deadline = Some(if missed == 0 {
        deadline + PERIOD
    } else {
        // Recenter after a gap so jitter at a slot boundary cannot repeatedly drop frames.
        frame_at + PERIOD / 2
    });
    Some(missed as u64)
}

#[cfg(test)]
#[test]
fn frame_pacing_keeps_fractional_refresh_with_small_jitter() {
    let mut pacing = None;
    let mut accepted = 0;
    for frame in 0..3600 {
        // 59.94 Hz, with up to 1.5 ms of timestamp variation.
        let elapsed_us = frame * 1_001_000_000 / 60_000 + (frame % 2) * 1_500;
        if frame_due(&mut pacing, elapsed_us, 60).is_some() {
            accepted += 1;
        }
    }
    assert_eq!(accepted, 3600);
}

#[cfg(test)]
#[test]
fn frame_pacing_caps_faster_capture_and_counts_long_gaps() {
    for fps in [30, 60] {
        let mut pacing = None;
        let mut accepted = 0;
        for frame in 0..=720 {
            let elapsed_us = frame * 1_000_000 / 72;
            if let Some(missed) = frame_due(&mut pacing, elapsed_us, fps) {
                assert_eq!(missed, 0);
                accepted += 1;
            }
        }
        assert_eq!(accepted, fps * 10 + 1);
        assert_eq!(
            frame_due(&mut pacing, 11_000_000, fps),
            Some(u64::from(fps - 1))
        );
        assert_eq!(frame_due(&mut pacing, 11_000_000, fps), None);
    }
}

#[cfg(test)]
#[test]
fn capture_interval_preserves_target_on_high_refresh_displays() {
    assert_eq!(capture_interval_us(60, None), 15_000);
    assert_eq!(capture_interval_us(60, Some(240)), 15_000);
    for hz in [75, 144, 165] {
        assert!(capture_interval_us(60, Some(hz)) * u64::from(hz) < 1_000_000 * u64::from(hz / 60));
    }
}

#[cfg(test)]
#[test]
fn freeze_clock_limits_repeats_and_keeps_timestamps_increasing() {
    let origin = Instant::now();
    let mut clock = FreezeClock::default();
    let timebase = (1_000_000, origin);
    assert_eq!(clock.timestamp(2_000_000), 2_000_000);
    assert_eq!(
        clock.repeat(timebase, origin + Duration::from_secs(2)),
        Some((3_000_000, true))
    );
    assert_eq!(
        clock.repeat(timebase, origin + Duration::from_millis(2999)),
        None
    );
    assert_eq!(
        clock.repeat(timebase, origin + Duration::from_secs(3)),
        Some((4_000_000, false))
    );
    assert!(clock.resume());
    assert!(!clock.resume());
    assert_eq!(clock.timestamp(3_999_999), 4_001_000);
    assert_eq!(
        clock.repeat(timebase, origin + Duration::from_millis(3100)),
        Some((4_100_000, true))
    );
}

#[derive(Default)]
struct Light {
    viewers: HashMap<String, Instant>,
    running: Option<(Control, LocalVideoTrack)>,
    failed: bool,
}

fn orphaned_light(name: &str, sid: &TrackSid, active_sid: Option<&TrackSid>) -> bool {
    name == LIGHT_TRACK && Some(sid) != active_sid
}

#[cfg(test)]
#[test]
fn reconnection_keeps_only_the_live_light_publication() {
    let previous = TrackSid::try_from("TR_previous".to_string()).unwrap();
    let republished = TrackSid::try_from("TR_republished".to_string()).unwrap();
    assert!(orphaned_light(LIGHT_TRACK, &previous, Some(&republished)));
    assert!(!orphaned_light(
        LIGHT_TRACK,
        &republished,
        Some(&republished)
    ));
    assert!(orphaned_light(LIGHT_TRACK, &republished, None));
    assert!(!orphaned_light("screen", &republished, None));
}

impl Light {
    fn request(&mut self, identity: String, assistir: bool) {
        if identity.is_empty() || identity.len() > 128 || identity.ends_with(":tela") {
            return;
        }
        if assistir {
            self.viewers.insert(identity, Instant::now());
        } else {
            self.viewers.remove(&identity);
        }
    }

    async fn stop(&mut self, room: &Room) {
        if let Some((control, track)) = self.running.take() {
            if let Err(error) = stop_capture(control) {
                eprintln!("Faixa leve: {error:#}");
            }
            self.unpublish(room, &track.sid()).await;
        }
    }

    async fn unpublish(&self, room: &Room, sid: &TrackSid) {
        let participant = room.local_participant();
        if room.connection_state() == ConnectionState::Connected
            && participant.track_publications().contains_key(sid)
            && let Err(error) = participant.unpublish_track(sid).await
        {
            eprintln!("Encerrar faixa leve: {error:#}");
        }
    }

    async fn reconcile(&mut self, room: &Room) {
        let present = room.remote_participants();
        self.viewers.retain(|identity, _| {
            present
                .keys()
                .any(|participant| participant.as_str() == identity)
        });
        let active_sid = self.running.as_ref().map(|(_, track)| track.sid());
        let publications = room.local_participant().track_publications();
        if active_sid
            .as_ref()
            .is_some_and(|sid| !publications.contains_key(sid))
        {
            self.stop(room).await;
            self.failed = false;
        }
        // A full reconnect can have copied a publication just before stop() took it.
        for (sid, publication) in publications {
            if orphaned_light(&publication.name(), &sid, active_sid.as_ref()) {
                self.unpublish(room, &sid).await;
            }
        }
    }

    async fn update(&mut self, room: &Room, main: &Setup) {
        if room.connection_state() != ConnectionState::Connected {
            return;
        }
        self.viewers
            .retain(|_, last| last.elapsed() < Duration::from_secs(45));
        if self.viewers.is_empty() {
            self.stop(room).await;
            self.failed = false;
        } else if self
            .running
            .as_ref()
            .is_some_and(|(capture, _)| capture.is_finished())
        {
            self.stop(room).await;
            self.fail("O segundo codificador não está disponível.");
        } else if self.running.is_none() && !self.failed {
            let mut setup = main.clone();
            setup.args.codec = Codec::H264;
            setup.args.res = Resolution::P720;
            setup.args.bitrate = 1500;
            setup.args.fps = 30;
            setup.args.limit_capture_fps = true;
            setup.args.nvenc_probe = None;
            setup.tuning.nvenc_preset = encoder::NvencPreset::default();
            setup.size = setup.args.res.dimensions();
            setup.source = NativeVideoSource::new_encoded(VideoResolution {
                width: setup.size.0,
                height: setup.size.1,
            });
            setup.stats = Arc::new(Mutex::new(Stats::default()));
            setup.requests = Arc::new(Requests::default());
            setup
                .requests
                .network
                .store(NETWORK_ACTIVE, Ordering::Relaxed);
            setup.recorder = None;
            let result = async {
                let track = publish_video(room, &setup, LIGHT_TRACK).await?;
                match start_capture(setup) {
                    Ok(Some(capture)) => Ok(Some((capture, track))),
                    missing_or_error => {
                        self.unpublish(room, &track.sid()).await;
                        missing_or_error.map(|_| None)
                    }
                }
            }
            .await;
            match result {
                Ok(running) => self.running = running,
                Err(error) => self.fail(format!("{error:#}")),
            }
        }
    }

    fn fail(&mut self, reason: impl std::fmt::Display) {
        self.failed = true;
        emit(serde_json::json!({"event":"light_error","reason":reason.to_string()}));
    }
}

pub async fn run(mut args: Publish, monitor_inventory: MonitorInventory) -> Result<()> {
    media::init().context("Não foi possível carregar o FFmpeg")?;
    let nvenc_preset = args
        .nvenc_probe
        .as_deref()
        .map(|path| {
            crate::probe::nvenc_recommendation(
                path,
                args.codec,
                args.res,
                args.fps,
                args.bitrate,
                args.hardware_quality,
                args.cbr,
            )
            .unwrap_or_else(|error| {
                eprintln!("Aviso: não foi possível ler o relatório do probe: {error:#}");
                Default::default()
            })
        })
        .unwrap_or_default();
    let tuning = encoder::Tuning {
        cbr: args.cbr,
        high_profile: args.hardware_quality,
        nvenc_preset,
    };
    let target = match args.source {
        Source::Display(_) | Source::Monitor(_) | Source::MonitorHandle(_) => {
            let (monitor, key) = bind_monitor(
                &args.source,
                &monitor_inventory().context(DISPLAY_SOURCE_RESELECT)?,
            )
            .context(DISPLAY_SOURCE_RESELECT)?;
            args.source = Source::Display(key);
            CaptureTarget::Monitor(monitor)
        }
        _ => CaptureTarget::Window(resolve_window(&args.source)?),
    };
    let window = match &target {
        CaptureTarget::Window(window) => Some(*window),
        CaptureTarget::Monitor(_) => None,
    };
    let size = if args.local_replay {
        if let CaptureTarget::Monitor(monitor) = &target
            && let Ok(refresh) = monitor.refresh_rate()
        {
            args.fps = args.fps.min(refresh.max(1));
        }
        local_dimensions(&target, args.res.dimensions())?
    } else {
        args.res.dimensions()
    };
    eprintln!(
        "Início: fonte {:?}, {:?} {}x{} {} fps, {} kbps, som {:?}, clipe local {}",
        args.source,
        args.codec,
        size.0,
        size.1,
        args.fps,
        args.bitrate,
        args.audio_pid,
        args.local_replay
    );
    let source = NativeVideoSource::new_encoded(VideoResolution {
        width: size.0,
        height: size.1,
    });
    let measure = args.measure;
    let duration = args
        .duration
        .or(measure.then_some(4))
        .map(Duration::from_secs);
    let published_audio = args.audio_pid.map(|pid| AudioTarget::Process {
        pid,
        include: !args.audio_exclude,
    });
    let game = match target {
        CaptureTarget::Window(window) => Some(AudioTarget::Process {
            pid: window.process_id()?,
            include: true,
        }),
        CaptureTarget::Monitor(_) => args
            .app_pid
            .map(|pid| AudioTarget::Process {
                pid,
                include: false,
            })
            .or_else(|| published_audio.clone()),
    };
    let call = args
        .app_pid
        .map(|pid| AudioTarget::Process { pid, include: true });
    let mut replay = replay::Replay::new(
        args.replay_dir.clone(),
        if published_audio.is_some() && !args.local_replay {
            None
        } else {
            game
        },
        call,
    );
    let replay_seconds = args.replay_seconds;
    let local = args.local_replay;
    let controlled = args.control_stdin;
    let pause_when_alone = args.pause_when_alone;
    let (room, mut events) = if let Some(url) = &args.url {
        let token = match &args.token {
            Some(token) => token.clone(),
            None => {
                let mut token = String::new();
                std::io::stdin().read_line(&mut token)?;
                ensure!(
                    !token.trim().is_empty(),
                    "O núcleo não recebeu o token de transmissão."
                );
                token.trim().to_owned()
            }
        };
        let mut room_options = RoomOptions::default();
        room_options.auto_subscribe = false;
        let (room, events) = Room::connect(url, &token, room_options)
            .await
            .context("Não foi possível conectar a transmissão à sala")?;
        (Some(room), Some(events))
    } else {
        (None, None)
    };
    let mut commands = controlled.then(stdin_commands);
    let result = async {
        let stats = Arc::new(Mutex::new(Stats::default()));
        let requests = Arc::new(Requests::default());
        if !local && !measure { requests.network.store(NETWORK_ACTIVE, Ordering::Relaxed); }
        let mut setup = Setup { args, window, monitor_inventory, source, size, stats: stats.clone(), requests: requests.clone(), tuning, recorder: Some(replay.recorder.clone()) };
        let original = if let Some(room) = &room {
            Some(publish_video(room, &setup, "screen").await.context("O servidor recusou a publicação da tela")?)
        } else {
            None
        };
        if let Err(error) = replay.configure(replay_seconds).await {
            if local { return Err(error); }
            replay::report_error(error);
        }
        let capture_start = Instant::now();
        let mut control = Some(start_capture(setup.clone()).context("Não foi possível iniciar a captura")?
            .context(DISPLAY_SOURCE_RESELECT)?);
        let mut alone = pause_when_alone && room.as_ref().is_some_and(|room| room.remote_participants().is_empty());
        let mut manual_pause = false;
        let mut was_paused = false;
        let mut audio = None;
        let mut light = Light::default();
        let mut diagnostic: Option<Diagnostic> = None;
        let result = async {
            let mut audio_pending = room.is_some() && published_audio.is_some();
            let audio_recorder = replay.recorder.clone();
            let audio_start = async {
                if let (Some(room), Some(target)) = (&room, published_audio) {
                    audio::Worker::start(room, target, audio_recorder).await
                } else {
                    std::future::pending().await
                }
            };
            tokio::pin!(audio_start);
            let start = Instant::now();
            let mut sample_start = start;
            let mut sample_start_utc = utc_millis();
            let mut cpu_start = process_ticks();
            let nvml = nvml_wrapper::Nvml::init().ok();
            let logical_cpus = std::thread::available_parallelism().map_or(1, |count| count.get()) as f64;
            let mut timer = tokio::time::interval(Duration::from_millis(100));
            let signal = tokio::signal::ctrl_c();
            tokio::pin!(signal);
            let mut started = !controlled;
            let is_display = matches!(setup.args.source, Source::Display(_));
            let mut display = monitor_signature(&setup);
            let mut size_check = Instant::now();
            let mut replay_status_at = Instant::now();
            let mut wait_from = start;
            let mut minimized = false;
            loop {
                tokio::select! {
                    result = &mut signal => { result?; break; }
                    result = &mut audio_start, if audio_pending => {
                        audio_pending = false;
                        audio = keep_game_audio(result, emit);
                    }
                    command = async {
                        match commands.as_mut() {
                            Some(rx) => rx.recv().await,
                            None => std::future::pending().await,
                        }
                    } => match command {
                        Some(Command::Stop) | None => break,
                        Some(Command::Pause) => manual_pause = true,
                        Some(Command::Resume) => manual_pause = false,
                        Some(Command::Bitrate { kbps }) if (1..=100_000).contains(&kbps) => {
                            setup.args.bitrate = kbps;
                            requests.kbps.store(kbps, Ordering::Relaxed);
                        }
                        Some(Command::Keyframe) => { requests.keyframe.store(true, Ordering::Relaxed); }
                        Some(Command::Replay { segundos }) => {
                            if let Err(error) = replay.configure(segundos).await { replay::report_error(error); }
                            if local && !replay.recorder.active() { break; }
                            requests.keyframe.store(true, Ordering::Relaxed);
                        }
                        Some(Command::Microphone { ativo, dispositivo }) => replay.microphone(ativo, dispositivo).await,
                        Some(Command::Light { participante, assistir }) => light.request(participante, assistir),
                        Some(Command::Diagnostic { pedido }) if valid_diagnostic_id(&pedido) => {
                            if original.is_none() || !started {
                                diagnostic_error(pedido, "indisponivel");
                            } else if diagnostic.is_some() {
                                diagnostic_error(pedido, "ocupado");
                            } else {
                                diagnostic = Some(Diagnostic { pedido, ..Diagnostic::default() });
                            }
                        }
                        Some(Command::Diagnostic { .. }) => {}
                        Some(Command::Clip) => { if let Err(error) = replay.save() { replay::report_error(error); } }
                        Some(Command::Bitrate { .. }) => eprintln!("Bitrate fora do intervalo de 1 a 100.000 kbps."),
                    },
                    event = async { match events.as_mut() { Some(rx) => rx.recv().await, None => std::future::pending().await } } => {
                        let room = room.as_ref().context("Evento sem sala")?;
                        match event {
                            None | Some(RoomEvent::Disconnected { .. }) => {
                                anyhow::bail!("A conexão com a sala caiu.");
                            }
                            Some(RoomEvent::ParticipantDisconnected(participant)) => {
                                if room.connection_state() == ConnectionState::Connected {
                                    light.viewers.remove(&participant.identity().to_string());
                                }
                                if pause_when_alone { alone = room.remote_participants().is_empty(); }
                            }
                            Some(RoomEvent::Reconnected) => {
                                light.reconcile(room).await;
                                if pause_when_alone { alone = room.remote_participants().is_empty(); }
                            }
                            Some(RoomEvent::Reconnecting) => {
                                if let Some(report) = &mut diagnostic { report.last_rtp = None; }
                                requests.rtc_target_bps.store(0, Ordering::Relaxed);
                                if pause_when_alone {
                                    alone = room.connection_state() == ConnectionState::Connected
                                        && room.remote_participants().is_empty();
                                }
                            }
                            Some(RoomEvent::ParticipantConnected(_)) if pause_when_alone => {
                                // The public SDK reports joins and leaves, but no last-subscriber event.
                                alone = room.connection_state() == ConnectionState::Connected
                                    && room.remote_participants().is_empty();
                            }
                            Some(RoomEvent::LocalTrackSubscribed { track })
                                if pause_when_alone && track.source() == TrackSource::Screenshare => {
                                alone = false;
                                requests.keyframe.store(true, Ordering::Relaxed);
                            }
                            _ => {}
                        }
                    }
                    _ = timer.tick() => {
                        if replay.recorder.active() && replay_status_at.elapsed() >= Duration::from_secs(1) {
                            replay_status_at = Instant::now();
                            replay.emit_state();
                        }
                        if let Some(worker) = audio.as_mut()
                            && let Err(error) = worker.check().await
                        {
                            audio = keep_game_audio(Err(error), emit);
                        }
                        if is_display && size_check.elapsed() >= Duration::from_secs(1) {
                            size_check = Instant::now();
                            let current = monitor_signature(&setup);
                            if current != display || control.as_ref().is_some_and(Control::is_finished) {
                                eprintln!("{}", if current.is_some() {
                                    "A tela escolhida mudou de modo ou voltou. Refazendo a captura."
                                } else {
                                    "A tela escolhida não está disponível. Captura suspensa."
                                });
                                if let Some(capture) = control.take() { let _ = stop_capture(capture); }
                                if let Some(room) = &room { light.stop(room).await; }
                                light.failed = false;
                            }
                            display = current;
                        }
                        if !is_display && control.as_ref().is_some_and(Control::is_finished) {
                            if controlled { anyhow::bail!("A captura foi encerrada pela janela ou pelo codificador."); }
                            break;
                        }
                        if duration.is_some_and(|limit| start.elapsed() >= limit) { break; }
                        let now_minimized = window_minimized(window);
                        if now_minimized != minimized {
                            minimized = now_minimized;
                            if controlled { emit(serde_json::json!({"event": "minimized", "value": minimized})); }
                        }
                        if minimized {
                            let now = Instant::now();
                            for active in control.iter().chain(light.running.iter().map(|(capture, _)| capture)) {
                                if let Some(mut capture) = active.callback().try_lock()
                                    && let Err(error) = capture.repeat_last_picture(now)
                                {
                                    eprintln!("Não foi possível repetir o quadro congelado: {error:#}");
                                    capture.session = None;
                                }
                            }
                        }
                        if !started {
                            let mut sample = stats.lock().unwrap();
                            if sample.encoded > 0 {
                                emit(serde_json::json!({"event": "started", "encoder": sample.encoder, "cpu_path": sample.cpu_path}));
                                sample.take_window();
                                started = true;
                                sample_start = Instant::now();
                                sample_start_utc = utc_millis();
                                cpu_start = process_ticks();
                            } else {
                                // A minimized game (CS2 behind Alt+Tab) sends no frames: wait for it
                                // instead of failing; the 12 s only count while the window is visible.
                                if minimized || (is_display && display.is_none()) {
                                    wait_from = Instant::now();
                                } else {
                                    ensure!(wait_from.elapsed() < Duration::from_secs(12), "A captura não enviou quadros. Confira se a janela está aberta e visível.");
                                }
                            }
                        }
                        let elapsed = sample_start.elapsed().as_secs_f64();
                        if !measure && started && elapsed >= if controlled { 2.0 } else { 5.0 } {
                            let mut sample = stats.lock().unwrap().take_window();
                            let end_utc = utc_millis();
                            let start_utc = std::mem::replace(&mut sample_start_utc, end_utc);
                            sample_start = Instant::now();
                            let (p50, p95) = encoder::percentiles(&mut sample.latency);
                            let gpu = nvml.as_ref().filter(|_| sample.nvenc)
                                .and_then(|nvml| nvml.device_by_index(0).ok())
                                .and_then(|device| device.encoder_utilization().ok())
                                .map(|utilization| utilization.utilization);
                            let cpu = process_ticks();
                            let cpu_percent = cpu.zip(cpu_start).map(|(now, last)| {
                                (now.saturating_sub(last) as f64 / 100_000.0) / (elapsed * logical_cpus)
                            });
                            let mut event = serde_json::json!({
                                "captured_fps": sample.captured as f64 / elapsed,
                                "encoded_fps": sample.encoded as f64 / elapsed,
                                "dropped_frames": sample.dropped,
                                "encode_ms_p50": p50, "encode_ms_p95": p95,
                                "bitrate_kbps": sample.bytes as f64 * 0.008 / elapsed,
                                "cpu_percent": cpu_percent, "gpu_encoder_percent": gpu,
                            });
                            if controlled {
                                event["event"] = "stats".into();
                            }
                            emit(event);
                            cpu_start = cpu;
                            if let (Some(report), Some(track)) = (&mut diagnostic, &original) {
                                let target = requests.rtc_target_bps.load(Ordering::Relaxed);
                                let ready = report.record(json!({
                                    "inicio_utc_ms": start_utc, "fim_utc_ms": end_utc,
                                    "sid": track.sid().to_string(),
                                    "adaptador": sample.adapter,
                                    "encoder": sample.encoder,
                                    "caminho": sample.encoder.map(|_| if sample.cpu_path { "cpu" } else { "gpu" }),
                                    "fps_captura": sample.captured as f64 / elapsed,
                                    "fps_codificado": sample.encoded as f64 / elapsed,
                                    "fps_sdk": sample.accepted as f64 / elapsed,
                                    "descartados": sample.dropped,
                                    "encode_p95_ms": p95,
                                    "kbps_codificado": sample.bytes as f64 * 0.008 / elapsed,
                                    "kbps_pedido": (target > 0).then_some(target as f64 / 1000.0),
                                    "kbps_aplicado": sample.applied_kbps,
                                    "pausado": was_paused,
                                    "minimizado": minimized,
                                }), rtp_counter(track).await);
                                if ready && let Some(report) = diagnostic.take() {
                                    emit(json!({"event":"diagnostico", "pedido": report.pedido, "amostras": report.samples}));
                                }
                            }
                        }
                    }
                }
                let paused = manual_pause || alone;
                if !local && paused != was_paused && stats.lock().unwrap().encoder.is_some() {
                    requests.network.store(if paused { NETWORK_OFF } else { NETWORK_KEY }, Ordering::Relaxed);
                    if !paused { requests.keyframe.store(true, Ordering::Relaxed); }
                    was_paused = paused;
                    if controlled { emit(serde_json::json!({"event":"pause_changed", "paused": paused})); }
                }
                let should_capture = capture_should_run(
                    !is_display || display.is_some(), was_paused,
                    replay.recorder.active(), minimized && control.is_some(),
                );
                if !should_capture {
                    if let Some(capture) = control.take() { stop_capture(capture)?; }
                } else if control.is_none() {
                    requests.keyframe.store(true, Ordering::Relaxed);
                    control = start_capture(setup.clone()).context("Não foi possível retomar a captura")?;
                    if control.is_none() { display = None; }
                }
                if let Some(room) = &room {
                    if !is_display || display.is_some() { light.update(room, &setup).await; }
                    else { light.stop(room).await; }
                }
            }
            Ok::<_, anyhow::Error>(())
        }.await;
        if let Some(report) = diagnostic.take() {
            diagnostic_error(report.pedido, "encerrado");
        }
        let capture_result = control.map_or(Ok(()), stop_capture);
        if let Some(room) = &room { light.stop(room).await; }
        if let Some(mut worker) = audio
            && let Err(error) = worker.stop().await
        {
            eprintln!("Encerrar captura do som do jogo: {error:#}");
        }
        capture_result.and(result)?;
        if measure {
            let mut stats = stats.lock().unwrap();
            ensure!(stats.encoded > 0, "A fonte não produziu vídeo na calibração.");
            let (_, p95_ms) = encoder::percentiles(&mut stats.latency);
            emit(serde_json::json!({"calibracao": {
                "fps": stats.encoded as f64 / capture_start.elapsed().as_secs_f64(),
                "p95_ms": p95_ms,
                "encoder": stats.encoder,
                "caminho": if stats.cpu_path { "cpu" } else { "gpu" },
            }}));
        }
        Ok(())
    }.await;
    replay.close().await;
    let close = match room {
        Some(room) => room.close().await,
        None => Ok(()),
    };
    result?;
    close.context("Não foi possível encerrar a conexão com a sala")?;
    Ok(())
}

pub fn emit(event: serde_json::Value) {
    // The app saves stderr to nucleo.log: every event goes there, the per-second stats once every 30.
    static STATS: AtomicU32 = AtomicU32::new(0);
    if event.get("captured_fps").is_none()
        || STATS.fetch_add(1, Ordering::Relaxed).is_multiple_of(30)
    {
        eprintln!("{event}");
    }
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{event}");
    let _ = stdout.flush();
}

fn process_ticks() -> Option<u64> {
    use windows::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetCurrentProcess, GetProcessTimes},
    };
    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    }
    .ok()?;
    let ticks =
        |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    Some(ticks(kernel) + ticks(user))
}

impl GraphicsCaptureApiHandler for Capture {
    type Flags = Setup;
    type Error = anyhow::Error;

    fn new(ctx: Context<Setup>) -> Result<Self> {
        let kbps = ctx.flags.args.bitrate;
        Ok(Self {
            setup: ctx.flags,
            session: None,
            first_timestamp: None,
            freeze_clock: FreezeClock::default(),
            last_key_request: None,
            next_frame_deadline: None,
            kbps,
            limit_kbps: kbps,
            pending_kbps: None,
            last_bitrate_change: Instant::now(),
            qsv_reset_supported: true,
        })
    }

    fn on_frame_arrived(&mut self, frame: &mut Frame, _: InternalCaptureControl) -> Result<()> {
        if window_minimized(self.setup.window) {
            return Ok(());
        }
        let mut stats = self.setup.stats.lock().unwrap();
        stats.captured += 1;
        let timestamp = frame.timestamp()?.Duration / 10;
        let (origin_us, origin) = *self
            .first_timestamp
            .get_or_insert_with(|| (timestamp, Instant::now()));
        let elapsed_us = timestamp.saturating_sub(origin_us).max(0) as u64;
        let args = &self.setup.args;
        let dimensions = (frame.width(), frame.height());
        let Some(missed) = frame_due(&mut self.next_frame_deadline, elapsed_us, args.fps) else {
            return Ok(());
        };
        stats.dropped += missed;
        drop(stats);
        let source = &self.setup.source;
        let manual = self.setup.requests.kbps.swap(0, Ordering::Relaxed);
        if manual != 0 {
            self.limit_kbps = manual;
        }
        let online = self.setup.requests.network.load(Ordering::Relaxed) != NETWORK_OFF;
        let requested = source
            .take_rate_control_request()
            .filter(|_| online)
            .map(|rate| {
                self.setup
                    .requests
                    .rtc_target_bps
                    .store(rate.target_bitrate_bps, Ordering::Relaxed);
                (rate.target_bitrate_bps / 1000).clamp(1, u64::from(self.limit_kbps)) as u32
            });
        let update = if args.adaptive_bitrate {
            if !online {
                self.pending_kbps = None;
            }
            let requested = (manual != 0).then_some(manual).or(requested);
            if manual != 0 && manual < self.kbps {
                Some(manual)
            } else {
                adaptive_target(
                    &mut self.pending_kbps,
                    self.kbps,
                    self.limit_kbps,
                    requested,
                    self.last_bitrate_change,
                    Instant::now(),
                )
            }
        } else if manual != 0 && manual != self.kbps {
            Some(manual)
        } else {
            requested.filter(|requested| requested.abs_diff(self.kbps) >= (self.kbps / 10).max(1))
        };
        let mut key = self.freeze_clock.resume();
        key |= source.take_keyframe_request();
        key |= self.setup.requests.keyframe.swap(false, Ordering::Relaxed);
        let input_changed = self
            .session
            .as_ref()
            .is_none_or(|session| session.input_size != dimensions);
        if let Some(target) = update {
            let why = if manual != 0 { "pedido do app" } else { "rede" };
            eprintln!("Bitrate {} -> {target} kbps ({why})", self.kbps);
            self.kbps = target;
            self.pending_kbps = None;
            self.last_bitrate_change = Instant::now();
        }
        let mut in_place = false;
        // QSV can emit a corrupt access unit during an in-place reset. An
        // exported clip must decode across bitrate changes without recovery.
        if args.adaptive_bitrate
            && self.qsv_reset_supported
            && !input_changed
            && update.is_some()
            && !self
                .setup
                .recorder
                .as_ref()
                .is_some_and(replay::Recorder::active)
            && let Some(session) = self.session.as_mut()
            && session.name.ends_with("_qsv")
        {
            in_place = session.encoder.update_qsv_bitrate(self.kbps, args.cbr);
            if in_place {
                session.kbps = self.kbps;
            }
        }
        if input_changed || (update.is_some() && !in_place) {
            let mut reusable = None;
            if let Some(mut old) = self.session.take() {
                old.encoder.send_eof()?;
                Self::send_packets(&self.setup, &mut old)?;
                if args.adaptive_bitrate && !input_changed {
                    reusable = Some((old.name, old.conversion));
                }
            }
            self.session = Some(self.open_session(frame, reusable)?);
            key = true;
        }
        let mut session = self.session.take().context("encoder session missing")?;
        let pts = timestamp;
        key |= self
            .last_key_request
            .is_none_or(|last| pts - last >= 2_000_000);
        if key {
            self.last_key_request = Some(pts);
        }
        let mut picture = match &mut session.conversion.gpu {
            Some(gpu) => gpu.convert(frame)?,
            None => {
                let mut temporary = None;
                let cache = if args.cache_cpu_scaler {
                    &mut session.conversion.scaler
                } else {
                    &mut temporary
                };
                let scaler = match cache {
                    Some(scaler) => scaler,
                    None => cache.insert(Scaler::new(dimensions, self.setup.size, session.fill)?),
                };
                cpu_convert(frame, scaler, session.last_picture.take())?
            }
        };
        let (width, height) = self.setup.size;
        picture.set_size(width, height);
        let timestamp_us = if self.setup.window.is_some() && !args.local_replay {
            self.freeze_clock.timestamp(pts)
        } else {
            pts
        };
        let result = session
            .submit(
                &mut picture,
                timestamp_us,
                Some(origin + Duration::from_micros(elapsed_us)),
                key,
            )
            .and_then(|()| Self::send_packets(&self.setup, &mut session));
        if in_place && let Err(error) = result {
            eprintln!("QSV bitrate reset failed, reopening encoder: {error:#}");
            self.qsv_reset_supported = false;
            let reusable = (session.name, session.conversion);
            drop(picture);
            drop(session.encoder);
            self.session = Some(self.open_session(frame, Some(reusable))?);
            self.last_key_request = None;
            return Ok(());
        }
        result?;
        if session.conversion.gpu.is_none() || (self.setup.window.is_some() && !args.local_replay) {
            session.last_picture = Some(picture);
        }
        self.session = Some(session);
        Ok(())
    }
}

fn adaptive_target(
    pending: &mut Option<(u32, Instant)>,
    current: u32,
    limit: u32,
    requested: Option<u32>,
    last_change: Instant,
    now: Instant,
) -> Option<u32> {
    // Keep the 20% dead band for fluctuations. A stable return to the preset
    // can be smaller, e.g. 7 -> 8 Mbps. Ignore tiny steps that would reopen the encoder.
    let is_recovery = |kbps: u32| {
        let gain = kbps.saturating_sub(current);
        gain * 5 >= current || (kbps == limit && gain * 20 >= current)
    };
    if let Some(target) = requested {
        let since = pending
            .filter(|(previous, _)| is_recovery(*previous) && is_recovery(target))
            .map_or(now, |(_, since)| since);
        *pending = Some((target, since));
    }
    let (target, since) = (*pending)?;
    let elapsed = now.saturating_duration_since(last_change);
    if current.saturating_sub(target) * 5 >= current {
        (elapsed >= Duration::from_millis(500)).then_some(target)
    } else if is_recovery(target) {
        (elapsed.min(now.saturating_duration_since(since)) >= Duration::from_secs(3))
            .then_some(target)
    } else {
        None
    }
}

#[cfg(test)]
#[test]
fn bitrate_drops_quickly_and_raises_after_sustained_recovery() {
    let start = Instant::now();
    let mut pending = None;
    let mut step = |when, target| {
        adaptive_target(
            &mut pending,
            5000,
            8000,
            target,
            start,
            start + Duration::from_millis(when),
        )
    };
    assert_eq!(step(0, Some(4000)), None);
    assert_eq!(step(499, None), None);
    assert_eq!(step(500, None), Some(4000));
    assert_eq!(step(600, Some(4001)), None);
    assert_eq!(step(700, Some(7000)), None);
    assert_eq!(step(3000, Some(5999)), None);
    assert_eq!(step(3100, Some(6000)), None);
    assert_eq!(step(6000, Some(6500)), None);
    assert_eq!(step(6100, None), Some(6500));
}

#[cfg(test)]
#[test]
fn recovers_the_preset_after_a_small_final_step() {
    let start = Instant::now();
    let mut pending = None;
    let mut step = |ms, target| {
        adaptive_target(
            &mut pending,
            7000,
            8000,
            target,
            start,
            start + Duration::from_millis(ms),
        )
    };
    assert_eq!(step(0, Some(7900)), None);
    assert_eq!(step(3000, Some(8000)), None);
    assert_eq!(step(5999, None), None);
    assert_eq!(step(6000, Some(8000)), Some(8000));
}

impl Capture {
    fn repeat_last_picture(&mut self, now: Instant) -> Result<()> {
        let network = self.setup.requests.network.load(Ordering::Relaxed);
        if network == NETWORK_OFF {
            return Ok(());
        }
        let (Some(session), Some(origin)) = (&mut self.session, self.first_timestamp) else {
            return Ok(());
        };
        if session.last_picture.is_none() {
            return Ok(());
        }
        let Some((timestamp_us, first)) = self.freeze_clock.repeat(origin, now) else {
            return Ok(());
        };
        if first {
            self.next_frame_deadline = None;
        }
        let mut key = first || network == NETWORK_KEY;
        key |= self.setup.source.take_keyframe_request();
        key |= self.setup.requests.keyframe.swap(false, Ordering::Relaxed);
        let mut picture = session.last_picture.take().unwrap();
        let result = session.submit(&mut picture, timestamp_us, None, key);
        session.last_picture = Some(picture);
        result?;
        Self::send_packets(&self.setup, session)
    }

    fn open_session(
        &self,
        frame: &Frame,
        reusable: Option<(&'static str, Conversion)>,
    ) -> Result<Session> {
        let args = &self.setup.args;
        self.setup.stats.lock().unwrap().adapter = gpu::capture_adapter(frame);
        let fill = args.stretch || fills_screen(self.setup.window, (frame.width(), frame.height()));
        let open = |name, conversion: Conversion| {
            let encoder = encoder::open(
                name,
                self.setup.size,
                args.fps,
                self.kbps,
                conversion.gpu.as_ref().map(gpu::Converter::output_pool),
                self.setup.tuning,
            )?;
            Ok::<_, anyhow::Error>(Session {
                name,
                encoder,
                kbps: self.kbps,
                conversion,
                input_size: (frame.width(), frame.height()),
                fill,
                pending: BTreeMap::new(),
                last_picture: None,
            })
        };
        let mut errors = Vec::new();
        if let Some((name, converter)) = reusable {
            match open(name, converter) {
                Ok(session) => return Ok(session),
                Err(err) => errors.push(format!("{name} with existing converter: {err:#}")),
            }
        }
        for name in encoder::candidates(args.codec, args.encoder) {
            let attempt = if args.cpu_path {
                open(name, Conversion::default())
            } else {
                let (width, height) = self.setup.size;
                gpu::Converter::new(frame, width, height, args.fps, name.ends_with("_qsv"), fill)
                    .and_then(|gpu| {
                        open(
                            name,
                            Conversion {
                                gpu: Some(gpu),
                                scaler: None,
                            },
                        )
                    })
                    .or_else(|error| {
                        open(name, Conversion::default())
                            .with_context(|| format!("D3D11: {error:#}"))
                    })
            };
            match attempt {
                Ok(session) => return Ok(session),
                Err(err) => errors.push(format!("{name}: {err:#}")),
            }
        }
        anyhow::bail!("no usable encoder: {}", errors.join("; "))
    }

    fn send_packets(setup: &Setup, session: &mut Session) -> Result<()> {
        let (width, height) = setup.size;
        let codec = match setup.args.codec {
            Codec::H264 => EncodedVideoCodec::H264,
            Codec::Av1 => EncodedVideoCodec::AV1,
        };
        encoder::drain(&mut session.encoder, |packet| {
            let pts = packet.pts().context("encoded packet missing PTS")?;
            let payload = packet.data().context("encoded packet missing data")?;
            let (timestamp_us, captured_at, started) = session
                .pending
                .remove(&pts)
                .context("unexpected encoded packet timestamp")?;
            let encode_ms = started.elapsed().as_secs_f64() * 1000.0;
            let key = packet.is_key();
            if let (Some(recorder), Some(captured_at)) = (&setup.recorder, captured_at) {
                recorder.video(
                    replay::VideoFormat {
                        codec: setup.args.codec,
                        width,
                        height,
                        fps: setup.args.fps,
                    },
                    captured_at,
                    key,
                    payload,
                );
            }
            let network = &setup.requests.network;
            let send = match network.load(Ordering::Relaxed) {
                NETWORK_ACTIVE => true,
                NETWORK_KEY if key => network
                    .compare_exchange(
                        NETWORK_KEY,
                        NETWORK_ACTIVE,
                        Ordering::Relaxed,
                        Ordering::Relaxed,
                    )
                    .is_ok(),
                _ => false,
            };
            if send {
                let accepted = setup.source.capture_encoded_frame(&EncodedVideoFrame {
                    codec,
                    payload,
                    timestamp_us,
                    resolution: VideoResolution { width, height },
                    frame_metadata: None,
                    frame_type: if key {
                        EncodedFrameType::Key
                    } else {
                        EncodedFrameType::Delta
                    },
                });
                ensure!(
                    accepted,
                    "LiveKit 0.12.0 rejected {codec:?} access unit in capture_encoded_frame"
                );
            }
            let mut stats = setup.stats.lock().unwrap();
            stats.encoded += 1;
            stats.accepted += u64::from(send);
            stats.applied_kbps = Some(session.kbps);
            stats.bytes += payload.len() as u64;
            stats.latency.push(if setup.args.measure {
                captured_at.map_or(encode_ms, |at| at.elapsed().as_secs_f64() * 1000.0)
            } else {
                encode_ms
            });
            stats.nvenc = session.name.ends_with("_nvenc");
            stats.encoder = Some(session.name);
            stats.cpu_path = session.conversion.gpu.is_none();
            Ok(())
        })
    }
}

fn cpu_convert(
    frame: &mut Frame,
    scaler: &mut Scaler,
    recycled: Option<AvFrame>,
) -> Result<AvFrame> {
    let mut buffer = frame.buffer()?;
    let pitch = buffer.row_pitch() as usize;
    scaler.scale_nv12(buffer.as_raw_buffer(), pitch, recycled)
}

#[tokio::test]
#[ignore = "requires a local LiveKit server and a development publisher token"]
async fn full_reconnect_removes_the_republished_light_track_without_capture() -> Result<()> {
    let url = std::env::var("STACKCALL_TEST_LIVEKIT_URL")?;
    let token = std::env::var("STACKCALL_TEST_PUBLISH_TOKEN")?;
    let (room, mut events) = Room::connect(&url, &token, RoomOptions::default()).await?;
    let participant = room.local_participant();
    for name in ["screen", LIGHT_TRACK] {
        let source = NativeVideoSource::new_encoded(VideoResolution {
            width: 1280,
            height: 720,
        });
        let track = LocalVideoTrack::create_video_track(name, RtcVideoSource::Native(source));
        participant
            .publish_track(
                LocalTrack::Video(track),
                TrackPublishOptions {
                    video_codec: VideoCodec::H264,
                    video_encoder: VideoEncoderBackend::PreEncoded,
                    simulcast: false,
                    ..Default::default()
                },
            )
            .await?;
    }
    let old = participant
        .track_publications()
        .into_values()
        .find(|publication| publication.name() == LIGHT_TRACK)
        .unwrap()
        .sid();
    room.simulate_scenario(livekit::SimulateScenario::FullReconnect)
        .await?;
    tokio::time::timeout(Duration::from_secs(35), async {
        while let Some(event) = events.recv().await {
            if matches!(event, RoomEvent::Reconnected) {
                return Ok(());
            }
        }
        anyhow::bail!("room closed before full reconnect")
    })
    .await??;
    let new = participant
        .track_publications()
        .into_values()
        .find(|publication| publication.name() == LIGHT_TRACK)
        .unwrap()
        .sid();
    assert_ne!(old, new, "a full reconnect must assign a new SID");
    Light::default().reconcile(&room).await;
    let remaining = participant.track_publications();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining.values().next().unwrap().name(), "screen");
    room.close().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires a local publish, a voice token and light requests on publisher stdin"]
async fn local_light_track_is_published_and_removed() -> Result<()> {
    let token = std::env::var("STACKCALL_TEST_VOICE_TOKEN")?;
    let (room, mut events) =
        Room::connect("ws://127.0.0.1:7880", &token, RoomOptions::default()).await?;
    let name = "teste-v05:tela";
    tokio::time::timeout(Duration::from_secs(18), async {
        while !room.remote_participants().values().any(|part| {
            part.identity().to_string() == name
                && part
                    .track_publications()
                    .values()
                    .any(|track| track.name() == "screen")
        }) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await?;
    for assistir in [true, false] {
        tokio::time::timeout(Duration::from_secs(20), async {
            while let Some(event) = events.recv().await {
                match event {
                    RoomEvent::TrackSubscribed { publication, .. }
                        if assistir && publication.name() == "screen-low" =>
                    {
                        return Ok(());
                    }
                    RoomEvent::TrackUnpublished { publication, .. }
                        if !assistir && publication.name() == "screen-low" =>
                    {
                        return Ok(());
                    }
                    _ => (),
                }
            }
            anyhow::bail!("A sala fechou antes da confirmação da faixa leve")
        })
        .await??;
        println!(
            "screen-low: {}",
            if assistir {
                "publicada e assinada"
            } else {
                "removida"
            }
        );
    }
    room.close().await?;
    Ok(())
}
