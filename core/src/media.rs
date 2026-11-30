use anyhow::{Context, Result, ensure};
use ffmpeg_sys_next::*;
use std::{
    ffi::{CStr, c_char, c_int},
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr::{self, NonNull},
    sync::{Mutex, OnceLock},
};

pub use ffmpeg_sys_next::{AVPictureType as Picture, AVPixelFormat as Pixel};

use windows::{
    Win32::{
        Foundation::HMODULE,
        System::LibraryLoader::{
            GetProcAddress, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
            LoadLibraryExW,
        },
    },
    core::{PCSTR, PCWSTR},
};

static FFMPEG_LOADING: Mutex<()> = Mutex::new(());

fn ffmpeg_dir() -> Result<PathBuf> {
    let executable = std::env::current_exe().context("Locating the Stackcall core executable")?;
    let dir = executable
        .parent()
        .context("Locating the Stackcall core directory")?;
    #[cfg(test)]
    if !dir.join("avutil-61.dll").is_file()
        && let Some(ffmpeg) = std::env::var_os("FFMPEG_DIR")
    {
        return Ok(PathBuf::from(ffmpeg).join("bin"));
    }
    Ok(dir.to_owned())
}

fn load_dll(dir: &Path, name: &str) -> Result<HMODULE> {
    let path = dir.join(name);
    ensure!(path.is_absolute(), "FFmpeg DLL path must be absolute");
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        LoadLibraryExW(
            PCWSTR(wide.as_ptr()),
            None,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    }
    .with_context(|| format!("loading {}", path.display()))
}

// WebRTC embeds FFmpeg symbols of its own. Resolve each call in the LGPL DLL
// to keep the two ABIs separate even when their exported names are identical.
macro_rules! dll {
    ($module:ident, $dll:literal, { $(fn $name:ident($($arg:ident: $ty:ty),* $(,)?) $(-> $ret:ty)?;)* }) => {
        #[allow(non_snake_case)]
        mod $module {
            use super::*;

            struct Api {
                $($name: unsafe extern "C" fn($($ty),*) $(-> $ret)?,)*
            }

            static API: OnceLock<Api> = OnceLock::new();

            pub fn init(dir: &Path) -> Result<()> {
                if API.get().is_some() {
                    return Ok(());
                }
                let library = load_dll(dir, $dll)?;
                let api = Api {
                    $($name: {
                        let symbol = PCSTR(concat!(stringify!($name), "\0").as_ptr());
                        let address = unsafe { GetProcAddress(library, symbol) }
                            .ok_or_else(|| anyhow::anyhow!("{} has no {}", $dll, stringify!($name)))?;
                        unsafe {
                            std::mem::transmute::<
                                unsafe extern "system" fn() -> isize,
                                unsafe extern "C" fn($($ty),*) $(-> $ret)?,
                            >(address)
                        }
                    },)*
                };
                // Keep each DLL loaded for the lifetime of its function table.
                let _ = API.set(api);
                Ok(())
            }

            $(#[allow(clippy::too_many_arguments)] // Match the FFmpeg function signature.
            pub unsafe fn $name($($arg: $ty),*) $(-> $ret)? {
                unsafe { (API.get().expect("FFmpeg DLL initialized").$name)($($arg),*) }
            })*
        }
        pub use $module::{$($name),*};
    };
}

pub fn init() -> Result<()> {
    static RESAMPLER: OnceLock<()> = OnceLock::new();
    let _loading = FFMPEG_LOADING.lock().unwrap();
    let dir = ffmpeg_dir()?;
    avutil::init(&dir)?;
    if RESAMPLER.get().is_none() {
        load_dll(&dir, "swresample-7.dll")?;
        let _ = RESAMPLER.set(());
    }
    avcodec::init(&dir)?;
    swscale::init(&dir)
}

pub fn init_muxer() -> Result<()> {
    init()?;
    let _loading = FFMPEG_LOADING.lock().unwrap();
    avformat::init(&ffmpeg_dir()?)
}
dll!(avcodec, "avcodec-63.dll", {
    fn avcodec_find_encoder_by_name(name: *const c_char) -> *const AVCodec;
    fn avcodec_alloc_context3(codec: *const AVCodec) -> *mut AVCodecContext;
    fn avcodec_free_context(ctx: *mut *mut AVCodecContext);
    fn avcodec_open2(
        ctx: *mut AVCodecContext,
        codec: *const AVCodec,
        options: *mut *mut AVDictionary,
    ) -> c_int;
    fn avcodec_send_frame(ctx: *mut AVCodecContext, frame: *const AVFrame) -> c_int;
    fn avcodec_receive_packet(ctx: *mut AVCodecContext, packet: *mut AVPacket) -> c_int;
    fn av_bsf_list_parse_str(spec: *const c_char, ctx: *mut *mut AVBSFContext) -> c_int;
    fn av_bsf_init(ctx: *mut AVBSFContext) -> c_int;
    fn av_bsf_send_packet(ctx: *mut AVBSFContext, packet: *mut AVPacket) -> c_int;
    fn av_bsf_receive_packet(ctx: *mut AVBSFContext, packet: *mut AVPacket) -> c_int;
    fn av_bsf_free(ctx: *mut *mut AVBSFContext);
    fn av_packet_alloc() -> *mut AVPacket;
    fn av_new_packet(packet: *mut AVPacket, size: c_int) -> c_int;
    fn av_packet_new_side_data(
        packet: *mut AVPacket,
        kind: AVPacketSideDataType,
        size: usize,
    ) -> *mut u8;
    fn av_packet_unref(packet: *mut AVPacket);
    fn avcodec_parameters_from_context(
        params: *mut AVCodecParameters,
        ctx: *const AVCodecContext,
    ) -> c_int;
    fn av_packet_free(packet: *mut *mut AVPacket);
});

dll!(avutil, "avutil-61.dll", {
    fn av_mallocz(size: usize) -> *mut std::ffi::c_void;
    fn av_rescale_q(value: i64, input: AVRational, output: AVRational) -> i64;
    fn av_channel_layout_default(layout: *mut AVChannelLayout, channels: c_int);
    fn av_buffer_ref(buffer: *const AVBufferRef) -> *mut AVBufferRef;
    fn av_buffer_unref(buffer: *mut *mut AVBufferRef);
    fn av_dict_set(
        dict: *mut *mut AVDictionary,
        key: *const c_char,
        value: *const c_char,
        flags: c_int,
    ) -> c_int;
    fn av_dict_free(dict: *mut *mut AVDictionary);
    fn av_strerror(err: c_int, buffer: *mut c_char, size: usize) -> c_int;
    fn av_frame_alloc() -> *mut AVFrame;
    fn av_frame_free(frame: *mut *mut AVFrame);
    fn av_frame_get_buffer(frame: *mut AVFrame, align: c_int) -> c_int;
    fn av_frame_make_writable(frame: *mut AVFrame) -> c_int;
    fn av_frame_is_writable(frame: *mut AVFrame) -> c_int;
    fn av_hwdevice_ctx_alloc(kind: AVHWDeviceType) -> *mut AVBufferRef;
    fn av_hwdevice_ctx_init(device: *mut AVBufferRef) -> c_int;
    fn av_hwdevice_ctx_create_derived(
        out: *mut *mut AVBufferRef,
        kind: AVHWDeviceType,
        source: *mut AVBufferRef,
        flags: c_int,
    ) -> c_int;
    fn av_hwframe_ctx_alloc(device: *mut AVBufferRef) -> *mut AVBufferRef;
    fn av_hwframe_ctx_init(frames: *mut AVBufferRef) -> c_int;
    fn av_hwframe_ctx_create_derived(
        out: *mut *mut AVBufferRef,
        pixel: AVPixelFormat,
        device: *mut AVBufferRef,
        source: *mut AVBufferRef,
        flags: c_int,
    ) -> c_int;
    fn av_hwframe_get_buffer(ctx: *mut AVBufferRef, frame: *mut AVFrame, flags: c_int) -> c_int;
    fn av_hwframe_map(dest: *mut AVFrame, source: *const AVFrame, flags: c_int) -> c_int;
});

dll!(avformat, "avformat-63.dll", {
    fn avformat_alloc_output_context2(
        ctx: *mut *mut AVFormatContext,
        format: *const AVOutputFormat,
        name: *const c_char,
        path: *const c_char,
    ) -> c_int;
    fn avformat_new_stream(ctx: *mut AVFormatContext, codec: *const AVCodec) -> *mut AVStream;
    fn avformat_write_header(ctx: *mut AVFormatContext, opts: *mut *mut AVDictionary) -> c_int;
    fn av_interleaved_write_frame(ctx: *mut AVFormatContext, packet: *mut AVPacket) -> c_int;
    fn av_write_trailer(ctx: *mut AVFormatContext) -> c_int;
    fn avformat_free_context(ctx: *mut AVFormatContext);
    fn avio_open(io: *mut *mut AVIOContext, path: *const c_char, flags: c_int) -> c_int;
    fn avio_closep(io: *mut *mut AVIOContext) -> c_int;
});

dll!(swscale, "swscale-10.dll", {
    fn sws_getContext(
        src_w: c_int,
        src_h: c_int,
        src_fmt: Pixel,
        dst_w: c_int,
        dst_h: c_int,
        dst_fmt: Pixel,
        flags: c_int,
        src_filter: *mut SwsFilter,
        dst_filter: *mut SwsFilter,
        param: *const f64,
    ) -> *mut SwsContext;
    fn sws_scale(
        ctx: *mut SwsContext,
        source: *const *const u8,
        source_stride: *const c_int,
        y: c_int,
        h: c_int,
        dest: *const *mut u8,
        dest_stride: *const c_int,
    ) -> c_int;
    fn sws_freeContext(ctx: *mut SwsContext);
});

pub fn check(code: i32) -> Result<()> {
    if code < 0 {
        let mut buffer = [0; 128];
        unsafe {
            av_strerror(code, buffer.as_mut_ptr(), buffer.len());
            anyhow::bail!(
                "{} ({code})",
                CStr::from_ptr(buffer.as_ptr()).to_string_lossy()
            );
        }
    }
    Ok(())
}

pub struct Frame(NonNull<AVFrame>);

// The frame header is owned and its FFmpeg buffers are ref-counted across threads.
unsafe impl Send for Frame {}

impl Frame {
    pub fn empty() -> Result<Self> {
        Ok(Self(NonNull::new(unsafe { av_frame_alloc() }).ok_or_else(
            || anyhow::anyhow!("could not allocate AVFrame"),
        )?))
    }

    pub fn new(format: Pixel, width: u32, height: u32) -> Result<Self> {
        let mut frame = Self::empty()?;
        frame.raw_mut().format = format as i32;
        frame.set_size(width, height);
        check(unsafe { av_frame_get_buffer(frame.as_mut_ptr(), 32) })?;
        Ok(frame)
    }

    pub fn as_ptr(&self) -> *const AVFrame {
        self.0.as_ptr()
    }
    pub fn as_mut_ptr(&mut self) -> *mut AVFrame {
        self.0.as_ptr()
    }
    pub fn raw_mut(&mut self) -> &mut AVFrame {
        unsafe { self.0.as_mut() }
    }
    pub fn set_size(&mut self, width: u32, height: u32) {
        self.raw_mut().width = width as i32;
        self.raw_mut().height = height as i32;
    }
    pub fn stride(&self, plane: usize) -> usize {
        unsafe { (*self.as_ptr()).linesize[plane] as usize }
    }
    pub fn plane_mut(&mut self, plane: usize, rows: usize) -> &mut [u8] {
        let size = self.stride(plane) * rows;
        unsafe { std::slice::from_raw_parts_mut(self.raw_mut().data[plane], size) }
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        let mut ptr = self.as_mut_ptr();
        unsafe { av_frame_free(&mut ptr) };
    }
}

/// Where the source lands inside the fixed output canvas: `(x, y, width, height)`, all even
/// (NV12 chroma is subsampled 2×2). `stretch` fills the canvas; otherwise the aspect ratio is
/// kept and the rest is black, like a stream canvas in OBS. Upscaling is allowed.
pub fn fit_rect(source: (u32, u32), canvas: (u32, u32), stretch: bool) -> (u32, u32, u32, u32) {
    let (cw, ch) = canvas;
    let (sw, sh) = (source.0.max(1) as u64, source.1.max(1) as u64);
    let (wide, tall) = (sw * u64::from(ch), sh * u64::from(cw));
    // Under 1% off (1366×768 vs 16:9) a 1-pixel bar is noise: fill.
    if stretch || wide.abs_diff(tall) * 100 <= tall {
        return (0, 0, cw, ch);
    }
    let even = |value: u64| (value as u32 & !1).max(2);
    let (w, h) = if sw * u64::from(ch) > sh * u64::from(cw) {
        (cw, even(u64::from(cw) * sh / sw).min(ch))
    } else {
        (even(u64::from(ch) * sw / sh).min(cw), ch)
    };
    (((cw - w) / 2) & !1, ((ch - h) / 2) & !1, w, h)
}

pub struct Scaler {
    context: NonNull<SwsContext>,
    input: Option<Frame>,
    input_size: (u32, u32),
    size: (u32, u32),
    rect: (u32, u32, u32, u32),
}

// The capture thread owns the scaler and only uses it through &mut self.
unsafe impl Send for Scaler {}

impl Scaler {
    pub fn new((input_w, input_h): (u32, u32), size: (u32, u32), stretch: bool) -> Result<Self> {
        let rect = fit_rect((input_w, input_h), size, stretch);
        let (_, _, width, height) = rect;
        let context = unsafe {
            sws_getContext(
                input_w as i32,
                input_h as i32,
                Pixel::AV_PIX_FMT_BGRA,
                width as i32,
                height as i32,
                Pixel::AV_PIX_FMT_NV12,
                SwsFlags::SWS_BILINEAR as i32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        let context =
            NonNull::new(context).context("could not initialize BGRA to NV12 conversion")?;
        Ok(Self {
            context,
            input: None,
            input_size: (input_w, input_h),
            size,
            rect,
        })
    }

    pub fn scale_nv12(
        &mut self,
        bytes: &[u8],
        pitch: usize,
        recycled: Option<Frame>,
    ) -> Result<Frame> {
        let (input_w, input_h) = self.input_size;
        let row_len = input_w as usize * 4;
        let rows = input_h as usize;
        let stride = i32::try_from(pitch).context("BGRA stride exceeds FFmpeg limits")?;
        let last_pixel = pitch
            .checked_mul(rows.saturating_sub(1))
            .and_then(|offset| offset.checked_add(row_len))
            .context("BGRA layout exceeds address space")?;
        ensure!(
            rows > 0 && pitch >= row_len && last_pixel <= bytes.len(),
            "Incomplete BGRA texture"
        );
        let (source, source_stride) = if bytes.len() - last_pixel >= 16 {
            (bytes.as_ptr(), stride)
        } else {
            // libswscale can read 16 bytes beyond the visible plane.
            let input = match self.input.as_mut() {
                Some(input) => input,
                None => self
                    .input
                    .insert(Frame::new(Pixel::AV_PIX_FMT_BGRA, input_w, input_h)?),
            };
            let stride = input.stride(0);
            for (dst, src) in input
                .plane_mut(0, rows)
                .chunks_mut(stride)
                .zip(bytes.chunks(pitch))
            {
                dst[..row_len].copy_from_slice(&src[..row_len]);
            }
            (
                unsafe { (*input.as_ptr()).data[0].cast_const() },
                stride as i32,
            )
        };
        let (width, height) = self.size;
        let (x, y, _, rect_h) = self.rect;
        let mut output = match recycled {
            Some(frame) if unsafe { av_frame_is_writable(frame.as_ptr().cast_mut()) > 0 } => frame,
            _ => Frame::new(Pixel::AV_PIX_FMT_NV12, width, height)?,
        };
        if (rect_h, self.rect.2) != (height, width) {
            // Black bars: Y = 16 and neutral chroma (128) in limited range.
            output.plane_mut(0, height as usize).fill(16);
            output.plane_mut(1, height as usize / 2).fill(128);
        }
        let rows = unsafe {
            let dst = output.raw_mut();
            let (luma, chroma) = (dst.linesize[0] as usize, dst.linesize[1] as usize);
            let planes = [
                dst.data[0].add(y as usize * luma + x as usize),
                dst.data[1].add((y / 2) as usize * chroma + x as usize),
                ptr::null_mut(),
                ptr::null_mut(),
            ];
            sws_scale(
                self.context.as_ptr(),
                [source, ptr::null(), ptr::null(), ptr::null()].as_ptr(),
                [source_stride, 0, 0, 0].as_ptr(),
                0,
                input_h as i32,
                planes.as_ptr(),
                dst.linesize.as_ptr(),
            )
        };
        check(rows)?;
        ensure!(rows == rect_h as i32, "FFmpeg converted only {rows} rows");
        Ok(output)
    }
}

impl Drop for Scaler {
    fn drop(&mut self) {
        unsafe { sws_freeContext(self.context.as_ptr()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_bgra_to_nv12_with_lgpl_dlls() -> Result<()> {
        init()?;
        let mut scaler = Scaler::new((16, 16), (16, 16), false)?;
        let mut output = scaler.scale_nv12(&[0; 16 * 16 * 4], 16 * 4, None)?;
        assert_eq!(output.raw_mut().format, Pixel::AV_PIX_FMT_NV12 as i32);
        assert_eq!(output.plane_mut(0, 16)[0], 16);
        assert_eq!(output.plane_mut(1, 8)[0], 128);
        let buffer = output.raw_mut().data[0];
        let mut white = scaler.scale_nv12(&[255; 16 * 16 * 4 + 16], 16 * 4, Some(output))?;
        assert_eq!(white.raw_mut().data[0], buffer);
        assert_eq!(white.plane_mut(0, 16)[0], 235);
        Ok(())
    }

    #[test]
    fn fits_source_inside_the_canvas() {
        // CS2 4:3 (1280×960) in 1080p: pillarbox, centered.
        assert_eq!(
            fit_rect((1280, 960), (1920, 1080), false),
            (240, 0, 1440, 1080)
        );
        // Same aspect ratio, upscaled, fills everything.
        assert_eq!(
            fit_rect((1366, 768), (1920, 1080), false),
            (0, 0, 1920, 1080)
        );
        // Wider than 16:9: letterbox.
        assert_eq!(
            fit_rect((2560, 1080), (1920, 1080), false),
            (0, 134, 1920, 810)
        );
        // Stretch ignores the aspect ratio.
        assert_eq!(
            fit_rect((1280, 960), (1920, 1080), true),
            (0, 0, 1920, 1080)
        );
        // Odd window sizes stay even.
        let (x, y, w, h) = fit_rect((1023, 719), (1280, 720), false);
        assert!(x % 2 == 0 && y % 2 == 0 && w % 2 == 0 && h % 2 == 0);
    }

    #[test]
    fn letterboxes_on_the_cpu_path() -> Result<()> {
        init()?;
        let mut scaler = Scaler::new((12, 16), (32, 16), false)?;
        let mut output = scaler.scale_nv12(&[255; 12 * 16 * 4], 12 * 4, None)?;
        let row = output.plane_mut(0, 16)[..32].to_vec();
        assert_eq!(row[0], 16, "bar stays black");
        assert_eq!(row[16], 235, "center has the source");
        let mut direct = Scaler::new((12, 16), (32, 16), false)?;
        let padded = [255; 68 * 16];
        let mut retained = unsafe { av_buffer_ref(output.raw_mut().buf[0]) };
        assert!(!retained.is_null());
        let result = direct.scale_nv12(&padded, 68, Some(output));
        let retained_pixels = unsafe { (*retained).data };
        let mut output = match result {
            Ok(output) => output,
            Err(error) => {
                unsafe { av_buffer_unref(&mut retained) };
                return Err(error);
            }
        };
        assert_ne!(output.raw_mut().data[0], retained_pixels);
        unsafe { av_buffer_unref(&mut retained) };
        assert!(direct.input.is_none());
        assert_eq!(output.plane_mut(0, 16)[..32], row);
        assert!(direct.scale_nv12(&padded[..650], 68, None).is_err());
        Ok(())
    }
}
