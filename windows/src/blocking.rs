//! Calls into other programs through Windows (a media player, the owner of the clipboard,
//! the audio service) can take as long as that program likes. Each kind has a thread of its
//! own, so a frozen one costs a phone a short wait and nobody else anything.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, OnceLock};
use std::time::Duration;

use tokio::runtime::{Handle, RuntimeFlavor};

type Job = Box<dyn FnOnce() + Send>;

pub struct Worker {
    name: &'static str,
    /// Runs once on the thread, before its first job.
    setup: fn(),
    jobs: OnceLock<mpsc::Sender<Job>>,
    stuck: Arc<AtomicBool>,
}

impl Worker {
    pub fn new(name: &'static str, setup: fn()) -> Self {
        Self {
            name,
            setup,
            jobs: OnceLock::new(),
            stuck: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Queues `job` behind the earlier ones and doesn't wait for it.
    pub fn post(&self, job: impl FnOnce() + Send + 'static) {
        let jobs = self.jobs.get_or_init(|| {
            let (jobs, queue) = mpsc::channel::<Job>();
            let setup = self.setup;
            let thread = std::thread::Builder::new().name(self.name.into());
            let started = thread.spawn(move || {
                setup();
                queue.into_iter().for_each(|job| job());
            });
            if let Err(e) = started {
                eprintln!("[{}] no thread: {e}", self.name);
            }
            jobs
        });
        let _ = jobs.send(Box::new(job));
    }

    /// Runs `job` and waits for it up to `limit`. After a job that took longer, the next
    /// ones fail at once instead of piling up, until it ends. A job still in the queue at the
    /// limit never runs; one that already started can't be taken back from the other program.
    pub fn run<T: Send + 'static>(
        &self,
        limit: Duration,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        if self.stuck.load(Ordering::Acquire) {
            return None;
        }
        let (done, result) = mpsc::sync_channel(1);
        // Whoever sets it first decides: the thread that starts the job, or the end of the wait.
        let decided = Arc::new(AtomicBool::new(false));
        let start = decided.clone();
        self.post(move || {
            if !start.swap(true, Ordering::AcqRel) {
                let _ = done.send(job());
            }
        });
        let value = off_link(|| result.recv_timeout(limit).ok());
        if value.is_none() {
            eprintln!("[{}] no answer in {limit:?}", self.name);
            decided.store(true, Ordering::Release);
            self.stuck.store(true, Ordering::Release);
            let stuck = self.stuck.clone();
            self.post(move || stuck.store(false, Ordering::Release));
        }
        value
    }
}

/// Runs `f` here, while the runtime carries on with everybody else on another thread.
pub fn off_link<T>(f: impl FnOnce() -> T) -> T {
    match Handle::try_current().map(|h| h.runtime_flavor()) {
        Ok(RuntimeFlavor::MultiThread) => tokio::task::block_in_place(f),
        _ => f(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn a_frozen_program_only_costs_its_own_caller_a_short_wait() {
        static PLAYER: OnceLock<Worker> = OnceLock::new();
        let player = PLAYER.get_or_init(|| Worker::new("player", || ()));
        let (unfreeze, frozen) = mpsc::channel::<()>();
        let limit = Duration::from_millis(500);

        let caller = tokio::spawn(async move {
            player.run(limit, move || {
                let _ = frozen.recv();
            })
        });
        // The runtime's only thread waits for the player, and the link still moves.
        tokio::time::sleep(Duration::from_millis(50)).await;
        let link = tokio::spawn(async { Instant::now() });
        let start = Instant::now();
        assert!(link.await.unwrap() - start < Duration::from_millis(250));
        assert!(caller.await.unwrap().is_none());

        // No second wait while it is still frozen.
        let start = Instant::now();
        assert!(player.run(limit, || ()).is_none());
        assert!(start.elapsed() < Duration::from_millis(250));

        unfreeze.send(()).unwrap();
        for _ in 0..100 {
            if player.run(limit, || 7) == Some(7) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the worker didn't come back");
    }

    #[test]
    fn a_job_that_ran_out_of_time_in_the_queue_never_runs() {
        let worker = Worker::new("player", || ());
        let (unfreeze, frozen) = mpsc::channel::<()>();
        worker.post(move || {
            let _ = frozen.recv();
        });
        let ran = Arc::new(AtomicBool::new(false));
        let late = ran.clone();
        let limit = Duration::from_millis(100);
        assert!(worker
            .run(limit, move || late.store(true, Ordering::Release))
            .is_none());

        unfreeze.send(()).unwrap();
        let (done, last) = mpsc::channel();
        worker.post(move || done.send(()).unwrap());
        last.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!ran.load(Ordering::Acquire));
    }
}
