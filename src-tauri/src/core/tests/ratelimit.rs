// Prompts (pair requests, guest and portal admissions) are capped per address.

use std::time::{Duration, Instant};

use crate::core::ratelimit::PromptLimiter;

#[test]
fn an_address_gets_a_few_prompts_a_minute_then_waits() {
    let limiter = PromptLimiter::new(3, Duration::from_secs(60));
    let start = Instant::now();
    for _ in 0..3 {
        assert!(limiter.allow("192.168.1.50", start));
    }
    assert!(!limiter.allow("192.168.1.50", start + Duration::from_secs(10)), "a fourth prompt within the minute");
    assert!(!limiter.allow("::ffff:192.168.1.50", start + Duration::from_secs(10)), "the same address mapped into IPv6");
    assert!(limiter.allow("192.168.1.51", start), "another address is not affected");
    assert!(limiter.allow("192.168.1.50", start + Duration::from_secs(61)), "allowed again once the minute has passed");
}
