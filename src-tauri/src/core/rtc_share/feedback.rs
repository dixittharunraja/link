// What the viewer tells the sender over RTCP (keyframe requests, loss, its bandwidth estimate) and the
// bitrate the encoder should use because of it.

use super::*;

/// What the viewer's RTCP feedback says, shared between the task that reads it and the thread that
/// encodes.
pub(super) struct Feedback {
    /// Any feedback at all has arrived, so the viewer is known to ask for what it misses.
    pub(super) seen: AtomicBool,
    /// The viewer asked for a keyframe (PLI or FIR).
    pub(super) keyframe_wanted: AtomicBool,
    /// The share of the picture's bitrate ceiling to use, in thousandths. Cut when the viewer
    /// reports loss, raised again slowly while it reports none.
    pub(super) share: AtomicU32,
    /// The viewer's own estimate of what it can receive (REMB), in bits a second; 0 until it sends one.
    pub(super) estimate: AtomicU32,
    /// Woken whenever the viewer reports, so the session acts on it at once.
    pub(super) changed: tokio::sync::Notify,
}

impl Default for Feedback {
    fn default() -> Self {
        Self { seen: AtomicBool::new(false), keyframe_wanted: AtomicBool::new(false), share: AtomicU32::new(1000), estimate: AtomicU32::new(0), changed: tokio::sync::Notify::new() }
    }
}

impl Feedback {
    /// The most a picture of this size may cost: about 8 Mbps at 1080p, more for bigger pictures.
    pub(super) fn ceiling(size: (u32, u32)) -> u32 {
        let pixels = size.0 as u64 * size.1 as u64;
        ((BITRATE_BPS_1080P as u64 * pixels / (1920 * 1080)) as u32).clamp(BITRATE_BPS_1080P * 3 / 4, MAX_BITRATE_BPS)
    }

    /// The bitrate to encode a picture of this size at now.
    pub(super) fn bitrate(&self, size: (u32, u32)) -> u32 {
        let share = self.share.load(Ordering::Relaxed);
        let mut bps = (Self::ceiling(size) as u64 * share as u64 / 1000) as u32;
        let estimate = self.estimate.load(Ordering::Relaxed);
        // The viewer's estimate counts only while the link is losing packets. Its estimate starts low and
        // grows only as more arrives, so honouring it on a clean link held the stream at its floor for good
        // (seen: 1000 kbit/s and ~10 frames a second on a LAN that carries 8 Mbps easily).
        if estimate > 0 && share < 1000 {
            // A little under the estimate, so the stream does not sit right at the edge of what fits.
            bps = bps.min(estimate / 10 * 9);
        }
        bps.max(MIN_BITRATE_BPS)
    }

    /// Takes in one receiver report's fraction of lost packets (out of 256) for the video.
    pub(super) fn on_loss(&self, fraction_lost: u8) {
        let share = self.share.load(Ordering::Relaxed);
        let next = match fraction_lost {
            // Over 10% lost: the link is overloaded, back off a quarter.
            26.. => share * 3 / 4,
            // 2% to 10%: ease off a little.
            6..=25 => share * 95 / 100,
            // Clean: creep back up, about 8% a report (reports come roughly once a second).
            _ => (share * 108 / 100).max(share + 1),
        };
        self.share.store(next.clamp(100, 1000), Ordering::Relaxed);
    }
}

/// Lets the viewer's keyframe requests, receiver reports and bandwidth estimates through to the
/// session (see `TrackLocalEvent`), one packet at a time so each reaches the track it is about.
/// Everything else stops here, after the interceptors that act on it have seen it.
#[derive(Default)]
pub(super) struct FeedbackForwarder {
    pub(super) reads: VecDeque<TaggedPacket>,
    pub(super) writes: VecDeque<TaggedPacket>,
}

impl rtc::sansio::Protocol<TaggedPacket, TaggedPacket, ()> for FeedbackForwarder {
    type Rout = TaggedPacket;
    type Wout = TaggedPacket;
    type Eout = ();
    type Error = rtc::shared::error::Error;
    type Time = Instant;

    fn handle_read(&mut self, msg: TaggedPacket) -> Result<(), Self::Error> {
        let Packet::Rtcp(packets) = &msg.message.packet else {
            self.reads.push_back(msg);
            return Ok(());
        };
        for packet in packets {
            let any = packet.as_any();
            if any.is::<PictureLossIndication>() || any.is::<FullIntraRequest>() || any.is::<ReceiverReport>() || any.is::<ReceiverEstimatedMaximumBitrate>() {
                // A compound packet is filed under the first SSRC it names, which may be the audio's;
                // split up, a keyframe request always reaches the video track.
                let message = AttributedPacket::new(Packet::Rtcp(vec![packet.clone()])).with(Attribute::DeliverToApplication);
                self.reads.push_back(TaggedPacket { now: msg.now, transport: msg.transport, message });
            }
        }
        Ok(())
    }

    fn poll_read(&mut self) -> Option<Self::Rout> {
        self.reads.pop_front()
    }

    fn handle_write(&mut self, msg: TaggedPacket) -> Result<(), Self::Error> {
        self.writes.push_back(msg);
        Ok(())
    }

    fn poll_write(&mut self) -> Option<Self::Wout> {
        self.writes.pop_front()
    }
}

impl Interceptor for FeedbackForwarder {
    fn bind_local_stream(&mut self, _info: &StreamInfo) {}
    fn unbind_local_stream(&mut self, _info: &StreamInfo) {}
    fn bind_remote_stream(&mut self, _info: &StreamInfo) {}
    fn unbind_remote_stream(&mut self, _info: &StreamInfo) {}
}

type RtcpPackets = Vec<Box<dyn rtc::rtcp::Packet>>;

/// Passes on the RTCP the viewer sends about one of this session's tracks.
pub(super) async fn poll_feedback(track: Arc<dyn TrackLocal>, out: mpsc::UnboundedSender<RtcpPackets>) {
    loop {
        match track.poll().await {
            Some(TrackLocalEvent::OnRtcpPacket(packets)) => {
                if out.send(packets).is_err() {
                    return;
                }
            }
            #[allow(unreachable_patterns)]
            Some(_) => {}
            // Not bound to the connection yet (or no longer): look again shortly. The task ends
            // with the session.
            None => tokio::time::sleep(Duration::from_millis(250)).await,
        }
    }
}

/// Acts on the viewer's feedback about the video track, whose SSRC is `video`.
pub(super) async fn read_feedback(mut packets: mpsc::UnboundedReceiver<RtcpPackets>, video: u32, feedback: Arc<Feedback>) {
    while let Some(batch) = packets.recv().await {
        for packet in batch {
            let any = packet.as_any();
            if let Some(pli) = any.downcast_ref::<PictureLossIndication>() {
                if pli.media_ssrc == video {
                    feedback.keyframe_wanted.store(true, Ordering::Relaxed);
                }
            } else if let Some(fir) = any.downcast_ref::<FullIntraRequest>() {
                if fir.media_ssrc == video || fir.fir.iter().any(|entry| entry.ssrc == video) {
                    feedback.keyframe_wanted.store(true, Ordering::Relaxed);
                }
            } else if let Some(report) = any.downcast_ref::<ReceiverReport>() {
                for block in report.reports.iter().filter(|block| block.ssrc == video) {
                    feedback.on_loss(block.fraction_lost);
                }
            } else if let Some(remb) = any.downcast_ref::<ReceiverEstimatedMaximumBitrate>() {
                if remb.ssrcs.is_empty() || remb.ssrcs.contains(&video) {
                    feedback.estimate.store(remb.bitrate.clamp(0.0, u32::MAX as f32) as u32, Ordering::Relaxed);
                }
            } else {
                continue;
            }
            feedback.seen.store(true, Ordering::Relaxed);
            feedback.changed.notify_one();
        }
    }
}
