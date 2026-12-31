//! Validate the stateless binding with a fresh local signing authority.
#[path = "support/contract.rs"]
mod fixture;
#[path = "../../checks/local_issuer.rs"]
mod local;
use admetos_sdk::{
    admission::Gate,
    auth::{Principal, Refused, Verifier},
    catalog::{Catalog, Handler},
    geometry::Geometry,
    mcp::{
        Call, Endpoint, Failure, Output, Profile,
        http::{Incoming, Response, Server},
    },
};
use serde_json::{Value, json};
use std::{cell::Cell, collections::BTreeSet};
const NOW: u64 = 1_800_000_001;
const MS: u64 = NOW * 1000;
const V: &str = "io.modelcontextprotocol/protocolVersion";
const C: &str = "io.modelcontextprotocol/clientCapabilities";
const VERSION: &str = "2026-07-28";
const OLD: &str = "2025-11-25";
const PATH: &str = "/v1/mcp";
const SUBJECT: &str = "urn:admetos:field-notes:note:server";

struct Lab {
    gate: Gate,
    catalog: Catalog<'static>,
    verify: Verifier,
    person: String,
    agent: String,
}
impl Lab {
    fn new() -> Self {
        let catalog = fixture::review();
        let i = local::Local::fresh("local");
        let verify = Verifier::new(
            local::ISSUER,
            catalog.resource().unwrap(),
            &serde_json::to_vec(&i.keys()).unwrap(),
            NOW,
        )
        .unwrap();
        Self {
            gate: Gate::new(3, 2, 1, Geometry::default()).unwrap(),
            person: format!("Bearer {}", i.sign(&local::person(NOW, "demo")).as_str()),
            agent: format!("Bearer {}", i.sign(&local::agent(NOW)).as_str()),
            verify,
            catalog,
        }
    }
    fn service(&self, p: Profile) -> Server<'_> {
        Server::new(PATH, &self.catalog, &self.gate, p).unwrap()
    }
    fn fields(&self) -> Vec<(&str, &str)> {
        vec![
            ("Authorization", &self.person),
            ("Content-Type", "Application/Json; Charset=UTF-8"),
            ("MCP-Protocol-Version", VERSION),
            ("Mcp-Method", "tools/call"),
            ("mcp-name", "get"),
        ]
    }
    fn call(&self, h: &mut Owner<'_>, req: Incoming<'_>) -> Response {
        self.service(Profile::PerRequest)
            .handle(req, &self.verify, || Ok(MS), h)
    }
    fn owner(&self) -> Owner<'_> {
        Owner {
            gate: &self.gate,
            reads: 0,
            lists: 0,
            uncertain: false,
        }
    }
}

struct Owner<'a> {
    gate: &'a Gate,
    reads: u32,
    lists: u32,
    uncertain: bool,
}
impl Endpoint for Owner<'_> {
    fn visible(
        &mut self,
        _: &Principal,
        tools: &[Handler<'_>],
    ) -> Result<BTreeSet<String>, Refused> {
        self.lists += 1;
        assert!(self.gate.usage().unwrap().identified >= 1);
        Ok(tools.iter().map(|h| h.rule.tool.to_owned()).collect())
    }
    fn execute(&mut self, c: Call<'_>) -> Result<Output, Failure> {
        assert_eq!(self.gate.usage().unwrap().routed, 1);
        assert_eq!(c.request().address().subject().as_str(), SUBJECT);
        self.reads += 1;
        if self.uncertain {
            return Err(Failure::Uncertain);
        }
        Ok(Output {
            value: json!({"version":0,"value":null}),
            etag: Some("\"admetos-v1-0\"".into()),
        })
    }
}
fn get() -> Value {
    json!({"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"get","_meta":{(V):VERSION,(C):{}},"arguments":{"urn":SUBJECT}}})
}
fn body() -> Vec<u8> {
    serde_json::to_vec(&get()).unwrap()
}
fn post<'a>(fields: &'a [(&str, &str)], body: &'a [u8]) -> Incoming<'a> {
    Incoming {
        method: "POST",
        path_and_query: PATH,
        headers: fields,
        body,
    }
}
fn check(reply: &Response, expected: u16) {
    assert_eq!(reply.status(), expected);
    let h: Vec<_> = reply.headers().collect();
    assert!(
        h.contains(&("cache-control", "no-store"))
            && h.contains(&("x-content-type-options", "nosniff"))
    );
    assert_eq!(
        expected == 200,
        h.contains(&("content-type", "application/json"))
    );
    assert_eq!(expected == 200, !reply.body().is_empty());
    assert_eq!(expected == 405, h.contains(&("allow", "POST")));
    assert_eq!(
        expected == 401,
        h.iter().any(|(k, _)| *k == "www-authenticate")
    );
}
fn json(r: Response) -> Value {
    check(&r, 200);
    serde_json::from_slice(r.body()).unwrap()
}

#[test]
fn require_exact_path_and_complete_authentication_every_time() {
    let lab = Lab::new();
    let mut host = lab.owner();
    let f = lab.fields();
    let data = body();
    for path in [
        "",
        "v1",
        "//",
        "/a/..",
        "/v1//mcp",
        "/v1/mcp/",
        "/v1/mcp?x",
        "/v1/%6dcp",
        "/v1/é",
    ] {
        assert!(Server::new(path, &lab.catalog, &lab.gate, Profile::Handshake).is_err());
        check(
            &lab.call(
                &mut host,
                Incoming {
                    path_and_query: path,
                    ..post(&f, &data)
                },
            ),
            404,
        );
    }
    for method in ["GET", "OPTIONS", "DELETE", "post"] {
        check(
            &lab.call(
                &mut host,
                Incoming {
                    method,
                    ..post(&f, &data)
                },
            ),
            405,
        );
    }
    check(&lab.call(&mut host, post(&f[1..], &data)), 401);
    for credential in [
        "Bearer",
        "Bearer ",
        "Bearer no",
        "Basic no",
        "Bearer a,b",
        "Bearer a b",
    ] {
        let mut bad = f.clone();
        bad[0].1 = credential;
        check(&lab.call(&mut host, post(&bad, &data)), 401);
    }
    assert_eq!((host.reads, host.lists), (0, 0));
    for token in [&lab.person, &lab.agent] {
        let mut ok = f.clone();
        ok[0].1 = token;
        let frame = json(lab.call(&mut host, post(&ok, &data)));
        assert_eq!(frame["result"]["structuredContent"]["version"], 0);
        check(&lab.call(&mut host, post(&ok[1..], &data)), 401);
    }
    assert_eq!(host.reads, 2);
    assert_eq!(lab.gate.usage().unwrap().total, 0);
}
#[test]
fn reject_ambiguous_or_oversized_input_at_the_boundary() {
    let lab = Lab::new();
    let mut h = lab.owner();
    let data = body();
    for (k, v, code) in [
        ("authorization", &*lab.person, 400),
        ("CONTENT-TYPE", "application/json", 400),
        ("mcp-method", "tools/call", 400),
        ("Mcp-Session-Id", "value", 400),
        ("mcp-extra", "x", 400),
        ("content-length", "2", 400),
        ("", "x", 400),
        ("two words", "x", 400),
        ("x", "x\r\n", 400),
        ("origin", "null", 403),
        ("Cookie", "x", 403),
        ("Proxy-Authorization", "no", 403),
        ("content-encoding", "gzip", 415),
        ("x-http-method-override", "POST", 403),
        ("admetos-internal-route", "x", 403),
    ] {
        let mut fields = lab.fields();
        fields.push((k, v));
        check(&lab.call(&mut h, post(&fields, &data)), code);
    }
    let mut fields = lab.fields();
    for media in [
        "text/plain",
        "application/json;charset=ascii",
        "application/json; charset=UTF-8;",
    ] {
        fields[1].1 = media;
        check(&lab.call(&mut h, post(&fields, &data)), 415);
    }
    let mut fields = lab.fields();
    let n = "n".repeat(16384);
    fields.extend([("x", &*n), ("y", &*n)]);
    check(&lab.call(&mut h, post(&fields, &data)), 431);
    check(&lab.call(&mut h, post(&[("a", "a"); 65], &data)), 431);
    let fields = lab.fields();
    check(
        &lab.call(&mut h, post(&fields, &vec![b' '; 512 * 1024 + 1])),
        413,
    );
    for bad in [r#"{"id":1,"id":1}"#, "[]", "null", "[{}]", "{}", ""] {
        check(&lab.call(&mut h, post(&fields, bad.as_bytes())), 400);
    }
    assert_eq!((h.reads, h.lists), (0, 0));
    assert_eq!(lab.gate.usage().unwrap().total, 0);
}
#[test]
fn revision_and_method_mirrors_are_mandatory() {
    let lab = Lab::new();
    let mut h = lab.owner();
    let fields = lab.fields();
    let data = body();
    for i in 2..5 {
        let mut bad = fields.clone();
        bad.remove(i);
        check(&lab.call(&mut h, post(&bad, &data)), 400);
        let mut bad = fields.clone();
        bad[i].1 = [OLD, "tools/list", "save"][i - 2];
        check(&lab.call(&mut h, post(&bad, &data)), 400);
    }
    let mut msg = get();
    msg["params"]["_meta"][V] = json!(OLD);
    check(
        &lab.call(&mut h, post(&fields, &serde_json::to_vec(&msg).unwrap())),
        400,
    );
    let mut msg = get();
    msg["params"]["_meta"]["unknown"] = json!(true);
    assert_eq!(
        json(lab.call(&mut h, post(&fields, &serde_json::to_vec(&msg).unwrap())))["error"]["code"],
        -32602
    );
    let mut msg = get();
    msg["params"]["arguments"]["urn"] = json!("urn:admetos:another:note:o");
    assert_eq!(
        json(lab.call(&mut h, post(&fields, &serde_json::to_vec(&msg).unwrap())))["result"]["isError"],
        true
    );
    assert_eq!(h.reads, 0);
    let mut f = fields[..4].to_vec();
    f[3].1 = "tools/list";
    let list = json!({"jsonrpc":"2.0","id":"list","method":"tools/list","params":{"_meta":{(V):VERSION,(C):{}}}});
    let response = json(lab.call(&mut h, post(&f, &serde_json::to_vec(&list).unwrap())));
    assert_eq!(response["result"]["tools"].as_array().unwrap().len(), 3);
    assert_eq!(response["result"]["cacheScope"], "private");
    assert_eq!(h.lists, 1);
}
#[test]
fn older_http_requests_need_the_revision_after_hello() {
    let lab = Lab::new();
    let mut h = lab.owner();
    let server = lab.service(Profile::Handshake);
    let mut send = |fields: &[(&str, &str)], msg: &Value| {
        server.handle(
            post(fields, &serde_json::to_vec(msg).unwrap()),
            &lab.verify,
            || Ok(MS),
            &mut h,
        )
    };
    let mut fields = lab.fields();
    let init = json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":OLD,
             "capabilities":{},"clientInfo":{"name":"test","version":"1"}}});
    check(&send(&fields[..3], &init), 400);
    assert_eq!(
        json(send(&fields[..2], &init))["result"]["protocolVersion"],
        OLD
    );
    fields[2].1 = OLD;
    let ready = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
    let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
    for msg in [&ready, &list] {
        check(&send(&fields[..2], msg), 400);
        check(&send(&fields, msg), 400);
    }
    check(&send(&fields[..3], &ready), 202);
    check(&send(&fields[..3], &list), 200);
    check(
        &send(
            &fields[..3],
            &json!({"jsonrpc":"2.0","method":"tools/call"}),
        ),
        400,
    );
    let mut msg = get();
    msg["params"].as_object_mut().unwrap().remove("_meta");
    assert_eq!(
        json(send(&fields[..3], &msg))["result"]["structuredContent"]["version"],
        0
    );
    // Both initialization and listing independently consult the owner.
    assert_eq!((h.lists, h.reads), (2, 1));
}
#[test]
fn rollback_cancellation_and_unknown_outcome_never_retry() {
    let lab = Lab::new();
    let mut h = lab.owner();
    let f = lab.fields();
    let data = body();
    let server = lab.service(Profile::PerRequest);
    for (times, reads) in [
        ([None, None, None], 0),
        ([Some(MS), Some(MS - 1), None], 0),
        ([Some(MS), Some(MS + 121000), None], 0),
        ([Some(MS), Some(MS), None], 1),
        ([Some(MS), Some(MS + 1), Some(MS)], 1),
        ([Some(MS), Some(MS), Some(MS + 121000)], 1),
    ] {
        let n = Cell::new(0);
        let clock = || {
            let i = n.get();
            n.set(i + 1);
            times[i].ok_or(Refused)
        };
        let before = h.reads;
        check(
            &server.handle(post(&f, &data), &lab.verify, clock, &mut h),
            503,
        );
        assert_eq!(h.reads - before, reads);
        assert_eq!(lab.gate.usage().unwrap().total, 0);
    }
    let before = h.reads;
    h.uncertain = true;
    check(&lab.call(&mut h, post(&f, &data)), 503);
    assert_eq!(h.reads - before, 1);
    assert_eq!(lab.gate.usage().unwrap().total, 0);
}
#[test]
fn charge_global_verified_workspace_then_actual_cell() {
    let lab = Lab::new();
    let mut h = lab.owner();
    let f = lab.fields();
    let data = body();
    let reserve = || lab.gate.prepare().unwrap();
    let a = reserve();
    let b = reserve();
    let c = reserve();
    check(&lab.call(&mut h, post(&f, &data)), 429);
    drop(c);
    let a = a.identify(local::ORG).unwrap();
    let b = b.identify(local::ORG).unwrap();
    check(&lab.call(&mut h, post(&f, &data)), 429);
    drop(b);
    let a = a.enter(SUBJECT).unwrap();
    let out = json(lab.call(&mut h, post(&f, &data)));
    assert_eq!(out["result"]["content"][0]["text"], "capacity_exhausted");
    assert_eq!(h.reads, 0);
    assert_eq!(lab.gate.usage().unwrap().total, 1);
    drop(a);
    check(&lab.call(&mut h, post(&f, &data)), 200);
    assert_eq!(h.reads, 1);
    assert_eq!(lab.gate.usage().unwrap().total, 0);
}
