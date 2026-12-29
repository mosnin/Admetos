//! Exercise the serial binding with verified credentials and an instrumented owner.
#[path = "support/contract.rs"]
mod fixture;
#[path = "../../checks/local_issuer.rs"]
mod local;
use admetos_sdk::{
    auth::{Principal, Refused, Verifier},
    catalog::Handler,
    mcp::{Call, Closed, Endpoint, Failure, Output, Profile, Session},
};
use fixture::*;
use local::{ISSUER, Local, agent, person};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const URN: &str = "urn:admetos:field-notes:note:session";
const V: &str = "io.modelcontextprotocol/protocolVersion";
const C: &str = "io.modelcontextprotocol/clientCapabilities";
const I: &str = "io.modelcontextprotocol/serverInfo";
const M: &str = "com.admetos/if-match";
const K: &str = "com.admetos/idempotency-key";
const E: &str = "com.admetos/tool-error";
const LATEST: &str = "2026-07-28";

#[derive(Default)]
struct Owner {
    effects: u32,
    visible: u32,
    hold: bool,
    refusal: Option<Failure>,
    bad_output: bool,
}
impl Endpoint for Owner {
    fn visible(
        &mut self,
        _: &Principal,
        eligible: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused> {
        self.visible += 1;
        if self.hold {
            return Err(Refused);
        }
        Ok(eligible.iter().map(|h| h.rule.tool.to_owned()).collect())
    }
    fn execute(&mut self, call: Call<'_>) -> Result<Output, Failure> {
        if self.hold {
            return Err(Failure::Forbidden);
        }
        if let Some(f) = self.refusal {
            return Err(f);
        }
        assert_eq!(call.request().address().subject().as_str(), URN);
        assert_eq!(call.arguments()["urn"], URN);
        if call.request().rule().tool == "save" {
            assert_eq!(call.operation_key(), Some("step"));
            assert_eq!(call.if_match(), Some("\"admetos-v1-0\""));
        } else {
            assert_eq!(call.operation_key(), None);
            assert_eq!(call.if_match(), None);
        }
        self.effects += 1;
        Ok(Output {
            value: if self.bad_output {
                Value::Null
            } else {
                json!({"version":0,"value":null})
            },
            etag: Some("\"admetos-v1-0\"".into()),
        })
    }
}
fn auth() -> (Principal, Principal) {
    let issuer = Local::fresh("sample");
    let at = 1_800_000_001;
    let verifier = Verifier::new(
        ISSUER,
        review().resource().unwrap(),
        &serde_json::to_vec(&issuer.keys()).unwrap(),
        at,
    )
    .unwrap();
    (
        verifier
            .verify(&issuer.sign(&person(at, "local")), at)
            .unwrap(),
        verifier.verify(&issuer.sign(&agent(at)), at).unwrap(),
    )
}
fn init(v: &str) -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":v,"clientInfo":{"name":"fixture","version":"1"},"capabilities":{}}})
}
fn message(method: &str, n: i32) -> Value {
    let mut req = json!({"jsonrpc":"2.0","id":n,"method":method,"params":{}});
    req["params"]["_meta"] = json!({(V):LATEST,(C):{}});
    req
}
fn save(n: i32) -> Value {
    let mut req = message("tools/call", n);
    req["params"]["name"] = json!("save");
    req["params"]["_meta"][M] = json!("\"admetos-v1-0\"");
    req["params"]["_meta"][K] = json!("step");
    req["params"]["arguments"] =
        json!({"urn":URN,"requestId":"step","version":0,"value":{"text":"sample"}});
    req
}
fn send(s: &mut Session<'_>, p: &Principal, h: &mut Owner, frame: &Value) -> Result<Value, Closed> {
    let raw = serde_json::to_vec(frame).unwrap();
    let Some(bytes) = s.process(p, &raw, h)? else {
        return Ok(Value::Null);
    };
    let res: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(res["jsonrpc"], "2.0");
    assert_eq!(res["id"], frame["id"]);
    assert_ne!(res.get("error").is_some(), res.get("result").is_some());
    Ok(res)
}

#[test]
fn handshake_pins_its_revision_and_ignores_notifications() {
    let c = review();
    let (p, _) = auth();
    for v in ["2025-11-25", "2025-06-18", "2025-03-26"] {
        let mut h = Owner::default();
        let mut s = Session::new(&c, Profile::Handshake, &p).unwrap();
        let mut hello = init("not-supported");
        hello["id"] = json!(-2);
        assert_eq!(
            send(&mut s, &p, &mut h, &hello).unwrap()["error"]["code"],
            -32022
        );
        let mut call = json!({"jsonrpc":"2.0","id":0,"method":"tools/call","params":{"name":"get","arguments":{"urn":URN}}});
        assert_eq!(
            send(&mut s, &p, &mut h, &call).unwrap()["error"]["code"],
            -32000
        );
        assert_eq!(
            send(&mut s, &p, &mut h, &init(v)).unwrap()["result"]["protocolVersion"],
            v
        );
        call["id"] = json!(2);
        assert_eq!(
            send(&mut s, &p, &mut h, &call).unwrap()["error"]["code"],
            -32000
        );
        let announce = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
        assert!(send(&mut s, &p, &mut h, &announce).unwrap().is_null());
        call.as_object_mut().unwrap().remove("id");
        assert!(send(&mut s, &p, &mut h, &call).unwrap().is_null());
        assert_eq!(h.effects, 0);
        assert!(
            send(&mut s, &p, &mut h, &save(3))
                .unwrap()
                .get("error")
                .is_some()
        );
        call["id"] = json!("test");
        let ready = send(&mut s, &p, &mut h, &call).unwrap();
        assert_eq!(ready["result"]["structuredContent"]["version"], 0);
        assert_eq!(
            ready["result"]["_meta"]["com.admetos/etag"],
            "\"admetos-v1-0\""
        );
        assert!(ready["result"].get("resultType").is_none());
        assert_eq!(
            send(&mut s, &p, &mut h, &call).unwrap()["error"]["code"],
            -32600
        );
        assert_eq!(h.effects, 1);
        assert_eq!(h.visible, 1);
    }
}

#[test]
fn modern_requests_check_revision_and_identity_each_time() {
    let c = review();
    let (human, p) = auth();
    let mut s = Session::new(&c, Profile::PerRequest, &p).unwrap();
    let mut h = Owner::default();
    for (i, method) in ["server/discover", "tools/list", "tools/call"]
        .into_iter()
        .enumerate()
    {
        let id = i32::try_from(i).unwrap();
        let msg = if i == 2 {
            save(id)
        } else {
            message(method, id)
        };
        let res = send(&mut s, &p, &mut h, &msg).unwrap();
        let r = &res["result"];
        assert_eq!(r["resultType"], "complete");
        assert_eq!(r["_meta"][I]["name"], ID);
        if i == 2 {
            assert!(r.get("ttlMs").is_none());
            assert_eq!(
                serde_json::from_str::<Value>(r["content"][0]["text"].as_str().unwrap()).unwrap(),
                r["structuredContent"]
            );
        } else {
            assert_eq!(r["ttlMs"], 0);
            assert_eq!(r["cacheScope"], "private");
            if i == 0 {
                assert_eq!(r["supportedVersions"], json!([LATEST]));
            }
            if i == 1 {
                assert_eq!(
                    r["tools"],
                    serde_json::from_slice::<Value>(BYTES).unwrap()["catalog"]
                );
            }
        }
    }
    assert_eq!(send(&mut s, &human, &mut h, &save(4)), Err(Closed));
    assert_eq!(send(&mut s, &p, &mut h, &save(5)), Err(Closed));
    assert_eq!((h.visible, h.effects), (2, 1));
}

#[test]
fn unknowns_mismatched_copies_and_downgrades_never_dispatch() {
    let c = review();
    let (_, p) = auth();
    let mut s = Session::new(&c, Profile::PerRequest, &p).unwrap();
    let mut h = Owner::default();
    for i in 1..=22 {
        let mut frame = save(i);
        let a = &mut frame["params"];
        match i {
            1 => a["_meta"][V] = json!("2025-11-25"),
            2 => a["_meta"][V] = json!("unknown"),
            3 => a["_meta"][C] = json!(null),
            4 => a["_meta"][K] = json!("other"),
            5 => a["_meta"][K] = Value::Null,
            6 => a["_meta"][M] = json!("*"),
            7 => a["_meta"][M] = json!("W/\"old\""),
            8 => a["_meta"]["delegation"] = json!("agent"),
            9 => a["_meta"]["approval"] = json!(true),
            10 => a["task"] = json!({}),
            11 => a["requestState"] = json!("extra"),
            12 => a["inputResponses"] = json!([]),
            13 => a["name"] = json!("other"),
            14 => a["arguments"]["requestId"] = json!("?"),
            15 => a["arguments"]["urn"] = json!("urn:admetos:foreign:note:id"),
            16 => a["arguments"]["urn"] = json!("urn:admetos:field-notes:user:id"),
            17 => a["arguments"] = json!([]),
            18 => a["name"] = json!("get"),
            19 => a["_meta"] = Value::Null,
            20 => frame["method"] = json!("resources/read"),
            21 => a["_meta"]["io.modelcontextprotocol/clientInfo"] = json!({"name":true}),
            _ => frame["method"] = json!("tools/list"),
        }
        let result = send(&mut s, &p, &mut h, &frame).unwrap();
        assert!(result.get("error").is_some() || result["result"]["isError"] == true);
    }
    assert_eq!((h.visible, h.effects), (0, 0));
    let ok = send(&mut s, &p, &mut h, &save(23)).unwrap();
    assert_eq!(ok["result"]["resultType"], "complete");
    assert_eq!(h.effects, 1);
}

#[test]
fn distinguishes_rollback_from_ambiguous_commit() {
    let c = review();
    let (_, p) = auth();
    let mut s = Session::new(&c, Profile::PerRequest, &p).unwrap();
    let mut h = Owner::default();
    for (id, (f, code)) in (0..).zip([
        (Failure::Forbidden, "forbidden"),
        (Failure::Conflict, "conflict"),
        (Failure::InvalidArgument, "invalid_argument"),
        (Failure::Precondition, "precondition_failed"),
        (Failure::NotFound, "not_found"),
        (Failure::Capacity, "capacity_exhausted"),
    ]) {
        h.refusal = Some(f);
        let res = send(&mut s, &p, &mut h, &save(id)).unwrap();
        let r = &res["result"];
        assert_eq!(r["_meta"][E]["error"]["code"], code);
        assert_eq!(r["isError"], true);
        assert!(r.get("structuredContent").is_none());
        assert_eq!(r["resultType"], "complete");
    }
    h.refusal = Some(Failure::Uncertain);
    assert_eq!(send(&mut s, &p, &mut h, &save(9)), Err(Closed));
    h.refusal = None;
    assert_eq!(send(&mut s, &p, &mut h, &save(10)), Err(Closed));
    assert_eq!(h.effects, 0);
    h.bad_output = true;
    let mut fresh = Session::new(&c, Profile::PerRequest, &p).unwrap();
    assert_eq!(send(&mut fresh, &p, &mut h, &save(1)), Err(Closed));
    assert_eq!(send(&mut fresh, &p, &mut h, &save(2)), Err(Closed));
    assert_eq!(h.effects, 1);
}

#[test]
fn no_control_or_retry_after_withdrawal_or_invalid_envelope() {
    let c = review();
    let (p, _) = auth();
    let mut s = Session::new(&c, Profile::PerRequest, &p).unwrap();
    let mut h = Owner {
        hold: true,
        ..Owner::default()
    };
    let r = send(&mut s, &p, &mut h, &save(1)).unwrap();
    assert_eq!(r["result"]["_meta"][E]["error"]["code"], "forbidden");
    assert_eq!(
        send(&mut s, &p, &mut h, &message("tools/list", 2)),
        Err(Closed)
    );
    h.hold = false;
    for raw in [
        b"[]".as_slice(),
        br#"{"id":3,"id":4,"method":"tools/call"}"#,
        br#"{"jsonrpc":"2.0","method":"tools/call","id":null}"#,
        b"{}\n{}",
    ] {
        let mut session = Session::new(&c, Profile::PerRequest, &p).unwrap();
        assert_eq!(session.process(&p, raw, &mut h), Err(Closed));
        assert_eq!(send(&mut session, &p, &mut h, &save(1)), Err(Closed));
    }
    assert_eq!(h.effects, 0);
}
