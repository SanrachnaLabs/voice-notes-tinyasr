use cpal::{
    FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use serde::Serialize;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{State, ipc::Channel};
use tempfile::NamedTempFile;
use tinyasr::{Event, Options, Session, Word};

use crate::{AppState, failure, packs};

const MODEL_RATE: u32 = 16_000;

#[derive(Default)]
pub struct Recorder {
    pub draft: Arc<Mutex<Option<NamedTempFile>>>,
    active: Mutex<Option<Active>>,
}

struct Active {
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Update {
    Listening,
    Transcript { text: String },
    Finished { text: String, duration: f64 },
    Error { message: String },
}

#[tauri::command]
pub fn start_recording(
    state: State<'_, AppState>,
    pack_id: String,
    language: String,
    events: Channel<Update>,
) -> Result<(), String> {
    let mut active = state.recorder.active.lock().map_err(failure)?;
    if active.as_ref().is_some_and(|job| !job.thread.is_finished()) {
        return Err("A dictation is already in progress.".into());
    }
    *state.recorder.draft.lock().map_err(failure)? = None;
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    let root = state.packs.clone();
    let draft = state.recorder.draft.clone();
    let drafts = state.drafts.clone();
    let thread = thread::Builder::new()
        .name("tinyasr-dictation".into())
        .spawn(move || {
            let result = (|| {
                let mut models = packs::load(&root, &pack_id, &language)?;
                let workers = thread::available_parallelism().map_or(1, |value| value.get().min(4));
                models.set_threads(workers);
                let origin = Instant::now();
                let options = Options {
                    clock: Some(Box::new(move || origin.elapsed().as_secs_f64())),
                    low_cpu: cfg!(target_os = "android"),
                    ..Options::default()
                };
                let mut recognition = Session::new(&models, &language, options)?;
                let file = NamedTempFile::new_in(drafts).map_err(failure)?;
                let Input {
                    stream,
                    samples,
                    rate,
                    broken,
                } = microphone()?;
                let format = hound::WavSpec {
                    channels: 1,
                    sample_rate: MODEL_RATE,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                };
                let mut audio = hound::WavWriter::new(file.reopen().map_err(failure)?, format)
                    .map_err(failure)?;
                let mut words = Transcript::default();
                let mut resampler = Resampler::new(rate);
                let mut length = 0_u64;
                stream.play().map_err(failure)?;
                events.send(Update::Listening).map_err(failure)?;
                let mut consume = |input: Vec<f32>| -> Result<(), String> {
                    let pcm = resampler.process(&input);
                    if pcm.is_empty() {
                        return Ok(());
                    }
                    for &sample in &pcm {
                        audio
                            .write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
                            .map_err(failure)?;
                    }
                    length += pcm.len() as u64;
                    if let Some(text) = words.update(recognition.push(&pcm)) {
                        events.send(Update::Transcript { text }).map_err(failure)?;
                    }
                    Ok(())
                };
                while !signal.load(Ordering::Relaxed) && !broken.load(Ordering::Relaxed) {
                    match samples.recv_timeout(Duration::from_millis(40)) {
                        Ok(input) => consume(input)?,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
                drop(stream);
                for input in samples.try_iter() {
                    consume(input)?;
                }
                if broken.load(Ordering::Relaxed) {
                    return Err("Microphone capture stopped unexpectedly. Try again.".into());
                }
                words.update(recognition.finish());
                audio.finalize().map_err(failure)?;
                if length == 0 {
                    return Err(
                        "No audio was captured. Check your microphone permission and input.".into(),
                    );
                }
                *draft.lock().map_err(failure)? = Some(file);
                events
                    .send(Update::Finished {
                        text: words.display,
                        duration: length as f64 / MODEL_RATE as f64,
                    })
                    .map_err(failure)?;
                Ok::<_, String>(())
            })();
            if let Err(message) = result {
                let _ = events.send(Update::Error { message });
            }
        })
        .map_err(failure)?;
    *active = Some(Active { stop, thread });
    Ok(())
}

#[tauri::command]
pub fn stop_recording(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(active) = state.recorder.active.lock().map_err(failure)?.as_ref() {
        active.stop.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub fn discard_draft(state: State<'_, AppState>) -> Result<(), String> {
    *state.recorder.draft.lock().map_err(failure)? = None;
    Ok(())
}

struct Input {
    stream: Stream,
    samples: Receiver<Vec<f32>>,
    rate: u32,
    broken: Arc<AtomicBool>,
}

fn microphone() -> Result<Input, String> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("No microphone was found.")?;
    let supported = device.default_input_config().map_err(failure)?;
    let config = supported.config();
    let rate = config.sample_rate;
    let (sender, samples) = sync_channel(96);
    let broken = Arc::new(AtomicBool::new(false));
    let stream = match supported.sample_format() {
        SampleFormat::F32 => input_stream::<f32>(&device, &config, sender, broken.clone()),
        SampleFormat::F64 => input_stream::<f64>(&device, &config, sender, broken.clone()),
        SampleFormat::I16 => input_stream::<i16>(&device, &config, sender, broken.clone()),
        SampleFormat::I32 => input_stream::<i32>(&device, &config, sender, broken.clone()),
        SampleFormat::U16 => input_stream::<u16>(&device, &config, sender, broken.clone()),
        _ => return Err("The microphone uses an unsupported sample format.".into()),
    }
    .map_err(failure)?;
    Ok(Input {
        stream,
        samples,
        rate,
        broken,
    })
}

fn input_stream<T: SizedSample + Sample>(
    device: &cpal::Device,
    config: &StreamConfig,
    output: SyncSender<Vec<f32>>,
    broken: Arc<AtomicBool>,
) -> Result<Stream, cpal::BuildStreamError>
where
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels);
    let callback_error = broken.clone();
    device.build_input_stream(
        config,
        move |input: &[T], _| {
            let mono = input
                .chunks_exact(channels)
                .map(|frame| {
                    frame.iter().copied().map(f32::from_sample).sum::<f32>() / channels as f32
                })
                .collect();
            if output.try_send(mono).is_err() {
                callback_error.store(true, Ordering::Relaxed);
            }
        },
        move |_| broken.store(true, Ordering::Relaxed),
        None,
    )
}

/// Area resampling keeps time across device callbacks and averages the source
/// interval into each 16 kHz sample.
struct Resampler {
    input_rate: u32,
    progress: u32,
    area: f32,
}
impl Resampler {
    fn new(input_rate: u32) -> Self {
        Self {
            input_rate,
            progress: 0,
            area: 0.0,
        }
    }
    fn process(&mut self, input: &[f32]) -> Vec<f32> {
        let mut output = Vec::new();
        for &value in input {
            let mut remaining = MODEL_RATE;
            while remaining > 0 {
                let length = remaining.min(self.input_rate - self.progress);
                self.area += value * length as f32;
                self.progress += length;
                remaining -= length;
                if self.progress == self.input_rate {
                    output.push(self.area / self.input_rate as f32);
                    self.area = 0.0;
                    self.progress = 0;
                }
            }
        }
        output
    }
}

#[derive(Default)]
struct Transcript {
    committed: String,
    display: String,
}
impl Transcript {
    fn update(&mut self, events: Vec<Event>) -> Option<String> {
        let mut display = None;
        for event in events {
            match event {
                Event::Commit(words) => {
                    append(&mut self.committed, words);
                    display = Some(self.committed.clone());
                }
                Event::Replace(words) => {
                    self.committed.clear();
                    append(&mut self.committed, words);
                    display = Some(self.committed.clone());
                }
                Event::Partial { open, tail } => {
                    let mut text = self.committed.clone();
                    append(&mut text, open);
                    append(&mut text, tail);
                    display = Some(text);
                }
                Event::Eou { .. } => {}
            }
        }
        let text = display?;
        if self.display == text {
            return None;
        }
        self.display = text.clone();
        Some(text)
    }
}

fn append(text: &mut String, words: Vec<Word>) {
    for word in words {
        if !text.is_empty() && !text.ends_with('\n') && !word.join && !word.text.starts_with('\n') {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampling_preserves_length_across_callbacks() {
        let mut resampler = Resampler::new(44_100);
        let mut output = resampler.process(&[0.25; 123]);
        output.extend(resampler.process(&vec![0.25; 44_100 - 123]));
        assert_eq!(output.len(), 16_000);
        assert!(output.iter().all(|&sample| (sample - 0.25).abs() < 1e-6));
    }

    #[test]
    fn optional_fixture_transcribes_with_the_bundled_pack() {
        let Ok(fixture) = std::env::var("TINYASR_TEST_WAV") else {
            return;
        };
        let cache = tempfile::tempdir().unwrap();
        let models = packs::load(cache.path(), "en-ru-uk", "en").unwrap();
        let mut reader = hound::WavReader::open(fixture).unwrap();
        assert_eq!(reader.spec().sample_rate, MODEL_RATE);
        let samples: Vec<f32> = reader
            .samples::<i16>()
            .map(|sample| sample.unwrap() as f32 / 32768.0)
            .collect();
        let mut transcript = Transcript::default();
        let mut session = Session::new(&models, "en", Options::default()).unwrap();
        for input in samples.chunks(640) {
            transcript.update(session.push(input));
        }
        transcript.update(session.finish());
        assert!(
            transcript.display.to_lowercase().contains("dictation test"),
            "{}",
            transcript.display
        );
    }
}

#[cfg(test)]
mod long_probe {
    use super::*;
    #[test]
    fn probe() {
        let cache = tempfile::tempdir().unwrap();
        let mut models = packs::load(cache.path(), "en-ru-uk", "en").unwrap();
        models.set_threads(4);
        let mut reader = hound::WavReader::open(std::env::var("LONG_WAV").unwrap()).unwrap();
        let samples: Vec<f32> = reader.samples::<i16>().map(|s| s.unwrap() as f32 / 32768.0).collect();
        let gain: f32 = std::env::var("GAIN").ok().and_then(|g| g.parse().ok()).unwrap_or(1.0);
        let samples: Vec<f32> = samples.iter().map(|s| (s * gain).clamp(-1.0, 1.0)).collect();
        let origin = Instant::now();
        let options = Options { clock: Some(Box::new(move || origin.elapsed().as_secs_f64())), ..Options::default() };
        let mut session = Session::new(&models, "en", options).unwrap();
        let (mut t, mut last) = (Transcript::default(), 0usize);
        for (i, chunk) in samples.chunks(640).enumerate() {
            t.update(session.push(chunk));
            let n = t.display.len();
            if n + 40 < last { println!("SHRANK at {}s: {last} -> {n}", i / 25); }
            last = n;
            if i % 250 == 249 { println!("{}s chars={n} committed={}", (i + 1) / 25, t.committed.len()); }
        }
        let before = t.display.len();
        t.update(session.finish());
        println!("gain {gain} finish: {before} -> {}", t.display.len());
    }
}
