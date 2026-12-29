//! Plays a few seconds of each song in a folder through MI_AO and reports what
//! it cost. It answers one question before a music player is built on it: can
//! this device decode FLAC and resample it to the codec's 48 kHz with room to
//! spare?
//!
//!   flactest <folder>           play, through libslotao.so
//!   flactest --check <folder>   decode only, for a machine with no MI_AO

use std::ffi::c_void;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;

use libloading::Library;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as MediaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

// slot's own resampler, so the cost measured is the cost the player will pay.
#[path = "../../upstream/slot/crates/slot/src/resample.rs"]
#[allow(dead_code)]
mod resample;
use resample::Resampler;

type Res<T> = Result<T, Box<dyn std::error::Error>>;

const OUT_HZ: u32 = 48_000;
const PERIOD: usize = 512;
/// 170 ms. A music player has no picture to keep up with, so the queue can be
/// deep enough to ride out a slow read from the card.
const QUEUE_BYTES: i32 = 16 * PERIOD as i32 * 4;
const SECONDS: usize = 20;
/// A quarter of full scale: nobody has a volume control during this.
const QUIETER: i16 = 4;
const SHIM: &str = "/mnt/SDCARD/System/libslotao.so";

struct Speaker {
    write: unsafe extern "C" fn(*const c_void, u32, u32, i32) -> i32,
    queued: unsafe extern "C" fn() -> i32,
    close: unsafe extern "C" fn(),
    _lib: Library,
}

impl Speaker {
    fn open() -> Res<Self> {
        // SAFETY: the signatures are those of shim/slotao.c, and the library
        // is kept alive beside the pointers taken from it.
        unsafe {
            let lib = Library::new(SHIM)?;
            let open = *lib.get::<unsafe extern "C" fn(u32, u32, u32) -> i32>(b"slotao_open\0")?;
            let write = *lib.get(b"slotao_write\0")?;
            let queued = *lib.get(b"slotao_queued\0")?;
            let close = *lib.get(b"slotao_close\0")?;
            let speaker = Speaker {
                write,
                queued,
                close,
                _lib: lib,
            };
            match open(OUT_HZ, 2, PERIOD as u32) {
                0 => Ok(speaker),
                e => Err(format!("MI_AO open: error {e}").into()),
            }
        }
    }

    fn queued(&self) -> i32 {
        // SAFETY: the channel is open for as long as self lives.
        unsafe { (self.queued)() }
    }
}

impl Drop for Speaker {
    fn drop(&mut self) {
        // SAFETY: closes what open() opened.
        unsafe { (self.close)() }
    }
}

#[derive(Default)]
struct Report {
    hz: u32,
    bits: u32,
    frames: usize,
    peak: u16,
    cpu: f64,
    dry: u32,
    errors: u32,
    bad_packets: u32,
}

fn cpu_secs() -> f64 {
    let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    // SAFETY: t is a live out-pointer.
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut t) };
    t.tv_sec as f64 + t.tv_nsec as f64 / 1e9
}

fn peak_memory() -> String {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find_map(|l| l.strip_prefix("VmHWM:").map(|v| v.trim().to_string()))
        })
        .unwrap_or_else(|| "unknown".into())
}

fn play(path: &Path, speaker: Option<&Speaker>) -> Res<Report> {
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let stream = MediaSourceStream::new(Box::new(File::open(path)?), Default::default());
    let mut format = symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )?
        .format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or("no audio track")?;
    let id = track.id;
    let mut decoder =
        symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;

    let mut report = Report {
        bits: track.codec_params.bits_per_sample.unwrap_or(0),
        ..Report::default()
    };
    let mut resampler: Option<Resampler> = None;
    let (mut stereo, mut converted, mut pending) = (Vec::new(), Vec::new(), Vec::new());

    while report.frames < SECONDS * OUT_HZ as usize {
        let began = cpu_secs();
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(MediaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.into()),
        };
        if packet.track_id() != id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(MediaError::DecodeError(_)) => {
                report.bad_packets += 1;
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        let mut samples = SampleBuffer::<i16>::new(decoded.capacity() as u64, spec);
        samples.copy_interleaved_ref(decoded);

        stereo.clear();
        for frame in samples.samples().chunks_exact(channels) {
            stereo.push(frame[0]);
            stereo.push(frame[if channels > 1 { 1 } else { 0 }]);
        }
        report.hz = spec.rate;
        if spec.rate == OUT_HZ {
            pending.extend_from_slice(&stereo);
            report.frames += stereo.len() / 2;
        } else {
            resampler
                .get_or_insert_with(|| Resampler::new(spec.rate as f64, OUT_HZ as f64))
                .process(&stereo, &mut converted);
            pending.extend_from_slice(&converted);
            report.frames += converted.len() / 2;
        }
        report.cpu += cpu_secs() - began;

        let whole = pending.len() / (PERIOD * 2) * (PERIOD * 2);
        for period in pending[..whole].chunks_exact_mut(PERIOD * 2) {
            for s in period.iter_mut() {
                report.peak = report.peak.max(s.unsigned_abs());
                *s /= QUIETER;
            }
            if let Some(speaker) = speaker {
                send(speaker, period, &mut report);
            }
        }
        pending.drain(..whole);
    }

    // Let the tail play out, but never wait on a codec that has stopped.
    if let Some(speaker) = speaker {
        for _ in 0..50 {
            if speaker.queued() <= 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    Ok(report)
}

fn send(speaker: &Speaker, period: &[i16], report: &mut Report) {
    // Bounded, so a codec that never drains cannot hang the boot.
    for _ in 0..100 {
        if speaker.queued() < QUEUE_BYTES {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    // The first periods find an empty queue by definition.
    if report.frames > OUT_HZ as usize && speaker.queued() == 0 {
        report.dry += 1;
    }
    // SAFETY: period holds PERIOD stereo frames.
    let err = unsafe { (speaker.write)(period.as_ptr().cast(), PERIOD as u32, 2, 200) };
    if err != 0 {
        report.errors += 1;
    }
}

fn songs(dir: &Path) -> Res<Vec<PathBuf>> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|e| Some(e.ok()?.path()))
        .filter(|p| {
            let hidden = p
                .file_name()
                .and_then(|n| n.to_str())
                .is_none_or(|n| n.starts_with('.'));
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
            !hidden && ["flac", "mp3"].iter().any(|k| ext.eq_ignore_ascii_case(k))
        })
        .collect();
    found.sort();
    Ok(found)
}

fn run() -> Res<bool> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let check = args.first().is_some_and(|a| a == "--check");
    if check {
        args.remove(0);
    }
    let dir = args.first().ok_or("usage: flactest [--check] <folder>")?;
    let songs = songs(Path::new(dir))?;
    if songs.is_empty() {
        return Err(format!("no .flac or .mp3 files in {dir}").into());
    }
    let speaker = if check { None } else { Some(Speaker::open()?) };
    let mut good = true;
    // At most six, so a whole album dropped in the folder is not a long wait.
    for song in songs.iter().take(6) {
        let name = song.file_name().unwrap_or_default().to_string_lossy();
        match play(song, speaker.as_ref()) {
            Ok(r) => {
                let secs = r.frames as f64 / OUT_HZ as f64;
                let load = if secs > 0.0 { 100.0 * r.cpu / secs } else { 0.0 };
                println!(
                    "{name}: {} Hz {} bit, {secs:.1} s, {load:.1}% of one core, peak {}, {} ran dry, {} send errors, {} bad packets",
                    r.hz, r.bits, r.peak, r.dry, r.errors, r.bad_packets
                );
                good &= r.frames > 0
                    && r.peak > 0
                    && r.dry == 0
                    && r.errors == 0
                    && r.bad_packets == 0;
            }
            Err(e) => {
                println!("{name}: FAILED: {e}");
                good = false;
            }
        }
    }
    println!("peak memory {}", peak_memory());
    Ok(good)
}

fn main() {
    match run() {
        Ok(true) => println!("result: ok"),
        Ok(false) => {
            println!("result: problems, see above");
            std::process::exit(1);
        }
        Err(e) => {
            println!("result: FAILED: {e}");
            std::process::exit(2);
        }
    }
}
