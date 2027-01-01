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
    /// Loudness of the microphone input as captured (RMS, 0 to 1).
    Level { rms: f32 },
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
                let mut gain = Gain::default();
                let mut meter = Meter::default();
                stream.play().map_err(failure)?;
                events.send(Update::Listening).map_err(failure)?;
                let mut consume = |input: Vec<f32>| -> Result<(), String> {
                    let mut pcm = resampler.process(&input);
                    if pcm.is_empty() {
                        return Ok(());
                    }
                    if let Some(rms) = meter.push(&pcm) {
                        events.send(Update::Level { rms }).map_err(failure)?;
                    }
                    gain.apply(&mut pcm);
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

/// Reports loudness about ten times a second.
#[derive(Default)]
struct Meter {
    squares: f32,
    count: u32,
}
impl Meter {
    fn push(&mut self, pcm: &[f32]) -> Option<f32> {
        self.squares += pcm.iter().map(|value| value * value).sum::<f32>();
        self.count += pcm.len() as u32;
        if self.count < MODEL_RATE / 10 {
            return None;
        }
        let rms = (self.squares / self.count as f32).sqrt();
        *self = Self::default();
        Some(rms)
    }
}

/// Raises quiet microphones: the recognizer drops words when speech is faint.
/// The gain falls at once for loud input, rises slowly, and never attenuates.
struct Gain {
    peak: f32,
    value: f32,
}
impl Default for Gain {
    fn default() -> Self {
        Self { peak: 0.1, value: 1.0 }
    }
}
impl Gain {
    fn apply(&mut self, pcm: &mut [f32]) {
        let loudest = pcm.iter().fold(0.0_f32, |peak, value| peak.max(value.abs()));
        self.peak = loudest.max(self.peak * 0.999);
        let target = (0.6 / self.peak).clamp(1.0, 8.0);
        self.value = if target < self.value {
            target
        } else {
            self.value + (target - self.value) * 0.05
        };
        for sample in pcm {
            *sample = (*sample * self.value).clamp(-1.0, 1.0);
        }
    }
}

#[derive(Default)]
struct Transcript {
    committed: Vec<Word>,
    /// Words not final yet.
    pending: Vec<Word>,
    /// Every word on screen.
    shown: Vec<Word>,
    display: String,
}
impl Transcript {
    fn update(&mut self, events: Vec<Event>) -> Option<String> {
        if events.is_empty() {
            return None;
        }
        for event in events {
            match event {
                Event::Commit(words) => {
                    self.committed.extend(words);
                    self.pending.clear();
                }
                Event::Replace(words) => {
                    self.committed = words;
                    self.pending.clear();
                }
                Event::Partial { open, tail } => {
                    self.pending = open;
                    self.pending.extend(tail);
                }
                Event::Eou { .. } => {}
            }
        }
        let mut current = self.committed.clone();
        current.extend(self.pending.iter().cloned());
        self.shown = keep_lost(&self.shown, current);
        let mut text = String::new();
        append(&mut text, &self.shown);
        if self.display == text {
            return None;
        }
        self.display = text.clone();
        Some(text)
    }
}

/// The recognizer can revise a stretch of speech into nothing, which would erase
/// words the speaker has already seen. Keeps runs of three or more such words:
/// ones with no new word anywhere near their time. Shorter runs are usually
/// early guesses that it was right to withdraw.
fn keep_lost(before: &[Word], mut now: Vec<Word>) -> Vec<Word> {
    const NEAR: f32 = 0.4;
    let replaced = |old: &Word| {
        now.iter()
            .any(|new| new.start < old.end + NEAR && old.start < new.end + NEAR)
    };
    let mut lost = Vec::new();
    let mut run = Vec::new();
    for old in before {
        if replaced(old) {
            if run.len() >= 3 {
                lost.append(&mut run);
            }
            run.clear();
        } else {
            run.push(old.clone());
        }
    }
    if run.len() >= 3 {
        lost.append(&mut run);
    }
    now.append(&mut lost);
    now.sort_by(|a, b| a.start.total_cmp(&b.start));
    now
}

fn append(text: &mut String, words: &[Word]) {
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

    fn words(text: &str, from: f32) -> Vec<Word> {
        text.split(' ')
            .enumerate()
            .map(|(i, word)| Word {
                text: word.into(),
                start: from + i as f32 * 0.5,
                end: from + i as f32 * 0.5 + 0.4,
                join: false,
            })
            .collect()
    }

    #[test]
    fn words_the_recognizer_blanks_stay_on_screen() {
        let mut transcript = Transcript::default();
        transcript.update(vec![Event::Partial { open: words("we will ship on friday", 0.0), tail: vec![] }]);
        transcript.update(vec![Event::Partial { open: words("then rest", 9.0), tail: vec![] }]);
        assert_eq!(transcript.display, "we will ship on friday then rest");
    }

    #[test]
    fn revised_words_are_replaced_and_short_guesses_dropped() {
        let mut transcript = Transcript::default();
        transcript.update(vec![Event::Partial { open: words("we wheel ship", 0.0), tail: vec![] }]);
        transcript.update(vec![Event::Commit(words("We will ship.", 0.0))]);
        assert_eq!(transcript.display, "We will ship.");
        transcript.update(vec![Event::Partial { open: words("um", 5.0), tail: vec![] }]);
        transcript.update(vec![Event::Partial { open: vec![], tail: vec![] }]);
        assert_eq!(transcript.display, "We will ship.");
    }

    #[test]
    fn gain_raises_quiet_input_without_clipping_loud_input() {
        let mut gain = Gain::default();
        let mut quiet = [0.05_f32; 160];
        for _ in 0..600 {
            quiet = [0.05; 160];
            gain.apply(&mut quiet);
        }
        assert!(quiet[0] > 0.2);
        let mut loud = [0.9_f32; 160];
        gain.apply(&mut loud);
        assert!((loud[0] - 0.9).abs() < 1e-6);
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
