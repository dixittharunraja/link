// The PC's half of the shared protocol contract (fixtures/protocol/contract.json): every case goes through the
// parser the PC really uses. LinkProtocolContractTest.java runs the same file through the phone's parser, so the
// two apps cannot drift apart on these messages.

use crate::core::packet::PacketStreamReader;
use crate::core::pairing::IncomingPair;
use serde_json::Value;

fn contract() -> Value {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/protocol/contract.json")).expect("contract file");
    serde_json::from_str(&text).expect("contract is JSON")
}

#[test]
fn packet_lines_are_read_as_the_contract_says() {
    for case in contract()["framing"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        // Through the reader every connection uses, a line at a time.
        let mut line = case["line"].as_str().unwrap().as_bytes().to_vec();
        line.push(b'\n');
        let parsed = PacketStreamReader::new().push(&line).into_iter().next();
        assert_eq!(parsed.is_some(), case["valid"].as_bool().unwrap(), "{name}");
        if let Some(packet) = parsed {
            assert_eq!(packet.packet_type, case["type"].as_str().unwrap(), "{name}");
            if let Some(id) = case["id"].as_i64() {
                assert_eq!(packet.id, id, "{name}");
            }
            assert_eq!(packet.payload_size, case["payloadSize"].as_i64(), "{name}");
        }
    }
}

#[test]
fn pair_requests_are_judged_as_the_contract_says() {
    for case in contract()["pairRequests"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let body = &case["body"];
        assert_eq!(IncomingPair::speaks_v2(body), case["speaksV2"].as_bool().unwrap(), "{name}");
        let outcome = match IncomingPair::from_request(body, 1_700_000_000, [7; 32], false, std::time::Instant::now()) {
            Ok(_) => "ok",
            Err(e) if format!("{e:?}").contains("Version") => "version",
            Err(_) => "malformed",
        };
        assert_eq!(outcome, case["outcome"].as_str().unwrap(), "{name}");
    }
}

#[test]
fn device_types_in_pool_lists_are_judged_as_the_contract_says() {
    for case in contract()["deviceTypes"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let t = case["type"].as_str().unwrap();
        assert_eq!(crate::core::trust::TrustStore::valid_device_type(t), case["valid"].as_bool().unwrap(), "{name}");
    }
}

#[test]
fn rendezvous_addresses_and_signatures_match_the_contract() {
    let c = &contract()["rendezvous"];
    let cert = hex::decode(c["certHex"].as_str().unwrap()).unwrap();
    assert_eq!(crate::core::internet::address(&cert), c["address"].as_str().unwrap());
    assert_eq!(crate::core::internet::signed_message(c["nonce"].as_str().unwrap()), c["signed"].as_str().unwrap());
}

#[test]
fn rendezvous_signals_are_read_as_the_contract_says() {
    use crate::core::internet::{parse_signal, SignalKind};
    for case in contract()["rendezvousSignals"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let parsed = parse_signal(&case["data"]);
        assert_eq!(parsed.is_some(), case["valid"].as_bool().unwrap(), "{name}");
        if let Some(signal) = parsed {
            let kind = match signal.kind {
                SignalKind::Offer => "offer",
                SignalKind::Answer => "answer",
                SignalKind::Restart => "restart",
            };
            assert_eq!(kind, case["kind"].as_str().unwrap(), "{name}");
            assert_eq!(signal.session, case["session"].as_str().unwrap(), "{name}");
            assert_eq!(signal.sdp, case["sdp"].as_str().unwrap(), "{name}");
        }
    }
}
