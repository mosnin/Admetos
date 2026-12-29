//! In-memory discovery controls. There is no token and no real network.
#[path = "support/contract.rs"]
mod contract;
use admetos_sdk::{
    discovery::{Client, Error, Post, Reply, Search, Transport},
    mcp::Profile,
    wire::{MAX_BYTES, parse},
};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    task::{Context, Poll, Waker},
};

const PROTOCOL: &str = "2026-07-28";
const SERVER: &str = "io.modelcontextprotocol/serverInfo";
const CATALOG: &str = "com.admetos/catalog";

fn run<R>(f: impl Future<Output = R> + Send) -> R {
    match std::pin::pin!(f)
        .as_mut()
        .poll(&mut Context::from_waker(Waker::noop()))
    {
        Poll::Ready(r) => r,
        Poll::Pending => panic!("in-memory reply unavailable"),
    }
}
fn recv(body: &Value) -> Reply {
    Reply::receive(
        200,
        Some("Application/JSON; Charset=UTF-8"),
        &serde_json::to_vec(body).unwrap(),
    )
    .unwrap()
}
fn rpc(id: u64, r: Value) -> Reply {
    recv(&json!({"jsonrpc":"2.0","id":id,"result":r}))
}
fn info() -> Value {
    json!({"name":"admetos","title":"Admetos","version":"0.1.0"})
}
fn hello(v: &str) -> Value {
    let caps = json!({"tools":{},"experimental":{(CATALOG):{"catalogVersion":1}}});
    if v == PROTOCOL {
        json!({"capabilities":{"tools":{},"extensions":caps["experimental"]},"supportedVersions":[PROTOCOL],
               "ttlMs":0,"cacheScope":"private","resultType":"complete","_meta":{(SERVER):info()}})
    } else {
        json!({"capabilities":caps,"protocolVersion":v,"serverInfo":info()})
    }
}
fn rendered(data: Value) -> Value {
    json!({"content":[{"type":"text","text":data.to_string()}],"structuredContent":data})
}
fn welcome() -> Reply {
    rpc(1, hello("2025-11-25"))
}
fn ack() -> Reply {
    Reply::receive(202, None, b"").unwrap()
}
struct Fake(VecDeque<Reply>);
impl Transport for Fake {
    async fn post(&mut self, request: Post) -> Result<Reply, Error> {
        assert_eq!(request.path(), "/acme");
        let v = parse(request.body()).unwrap();
        assert_eq!(v["jsonrpc"], "2.0");
        match v["method"].as_str().unwrap() {
            "initialize" | "notifications/initialized" | "server/discover" => (),
            "tools/call" => assert!(matches!(
                v["params"]["name"].as_str(),
                Some("admetos_search" | "admetos_describe")
            )),
            _ => panic!("unapproved operation"),
        }
        assert!(!request.headers().any(|(k, _)| k == "authorization"));
        Ok(self.0.pop_front().expect("too many outbound requests"))
    }
}
fn connect(initial: Vec<Reply>, p: Profile) -> Result<Client<Fake>, Error> {
    run(Client::connect(Fake(initial.into()), "acme", p))
}
fn legacy(replies: Vec<Reply>) -> Client<Fake> {
    let mut first = vec![welcome(), ack()];
    first.extend(replies);
    connect(first, Profile::Handshake).unwrap()
}
fn one(data: Value) -> Client<Fake> {
    legacy(vec![rpc(2, rendered(data))])
}
fn fail<T>(result: Result<T, Error>, expected: Error) {
    assert_eq!(result.err(), Some(expected));
}

#[test]
fn http_only_takes_final_json_or_empty_accepted() {
    for s in [
        400, 401, 403, 404, 409, 429, 500, 503, 301, 302, 307, 308, 204, 206, 202,
    ] {
        fail(
            Reply::receive(s, Some("application/json"), b"{}"),
            if matches!(s, 401 | 403) {
                Error::Refused
            } else {
                Error::Unavailable
            },
        );
    }
    for t in [
        None,
        Some("text/plain"),
        Some("text/event-stream"),
        Some("application/json, text/json"),
        Some("application/json;charset=utf-16"),
        Some("application/json;\tcharset=utf-8"),
        Some("application/json; charset=utf-8;charset=utf-8"),
    ] {
        fail(Reply::receive(200, t, b"{}"), Error::Protocol);
    }
    for b in [
        &b""[..],
        b"{} {}",
        br#"{"id":3,"id":3}"#,
        b"{",
        &vec![b' '; MAX_BYTES + 1],
    ] {
        fail(
            Reply::receive(200, Some("application/json"), b),
            Error::Protocol,
        );
    }
}
#[test]
fn profiles_negotiate_once_and_do_not_retry() {
    for v in ["2025-03-26", "2025-06-18", "2025-11-25"] {
        let c = connect(vec![rpc(1, hello(v)), ack()], Profile::Handshake).unwrap();
        assert_eq!(c.version(), v);
        assert!(c.supports_selection());
    }
    for input in [
        hello(PROTOCOL),
        hello("next"),
        json!({"protocolVersion":"2025-11-25","capabilities":{}}),
    ] {
        fail(
            connect(vec![rpc(1, input)], Profile::Handshake),
            Error::Protocol,
        )
    }
    fail(
        connect(vec![welcome(), welcome()], Profile::Handshake),
        Error::Protocol,
    );
    let c = connect(vec![rpc(1, hello(PROTOCOL))], Profile::PerRequest).unwrap();
    assert_eq!(c.version(), PROTOCOL);
    assert!(c.supports_selection());
    for (key, bad) in [
        ("supportedVersions", json!(["next"])),
        ("supportedVersions", json!([PROTOCOL, null])),
        ("cacheScope", json!("public")),
        ("ttlMs", json!(1)),
        ("resultType", json!("task")),
    ] {
        let mut h = hello(PROTOCOL);
        h[key] = bad;
        fail(
            connect(vec![rpc(1, h)], Profile::PerRequest),
            Error::Protocol,
        )
    }
}
#[test]
fn local_refusals_send_nothing() {
    for slug in [
        "",
        "a",
        "https://example.org",
        "../acme",
        "Acme",
        "a_b",
        "/acme",
        "xx?foo",
        "ab-",
    ] {
        fail(
            run(Client::connect(
                Fake(VecDeque::new()),
                slug,
                Profile::Handshake,
            )),
            Error::Invalid,
        );
    }
    let mut c = legacy(vec![]);
    for id in ["admetos", "", "ab#c", "foo_bar"] {
        fail(run(c.search(id, None, 1)), Error::Invalid);
        fail(run(c.describe(id, "read")), Error::Invalid);
    }
    for n in [0, 26, u8::MAX] {
        fail(run(c.search("acme", None, n)), Error::Invalid)
    }
    for q in ["\u{0000}", "\u{001b}", "\n", &"😀".repeat(251)] {
        fail(run(c.search("acme", Some(q), 25)), Error::Invalid)
    }
    for name in ["", "@call", "read:all", &"x".repeat(129)] {
        fail(run(c.describe("acme", name)), Error::Invalid);
    }
    let app = contract::review();
    for list in [vec![], vec!["save", "save"], vec!["write"], vec!["get"; 26]] {
        fail(run(c.require_page(&app, &list)), Error::Invalid);
    }
    let mut h = hello("2025-11-25");
    h["capabilities"]["experimental"] = json!({});
    let mut c = connect(vec![rpc(1, h), ack()], Profile::Handshake).unwrap();
    assert!(!c.supports_selection());
    fail(run(c.require_page(&app, &["get"])), Error::Unavailable);
}
#[test]
fn enforce_frame_identity_and_exclude_action_metadata() {
    let base = rendered(json!({"apps":[]}));
    for r in [
        recv(&json!({"jsonrpc":"2.0","result":base,"id":2,"error":null})),
        recv(&json!({"jsonrpc":"2.0","result":base,"id":"2"})),
        recv(&json!({"jsonrpc":"2.0","result":base,"id":2,"method":"tools/call"})),
        rpc(1, base.clone()),
        ack(),
    ] {
        fail(run(legacy(vec![r]).installed()), Error::Protocol);
    }
    for (key, bad) in [
        ("_meta", json!({"com.admetos/etag":"only-for-operation"})),
        ("_meta", json!({(CATALOG):{}})),
        ("_meta", json!({(SERVER):info()})),
        ("untrusted", json!([])),
        ("resultType", json!("task")),
        ("isError", json!("false")),
        ("content", json!([])),
    ] {
        let mut r = base.clone();
        r[key] = bad;
        fail(run(legacy(vec![rpc(2, r)]).installed()), Error::Protocol)
    }
    for r in [
        recv(&json!({"jsonrpc":"2.0","error":{"message":"suppressed","code":-32600},"id":2})),
        rpc(
            2,
            json!({"isError":true,"content":[{"type":"text","text":"suppressed"}]}),
        ),
    ] {
        fail(run(legacy(vec![r]).installed()), Error::Unavailable);
    }
}

#[test]
fn use_app_ids_not_titles_or_hints() {
    let a = json!({"id":"all","name":"Same"});
    let b = json!({"id":"any","name":"Same"});
    let mut c = one(json!({"apps":[a,b]}));
    let apps = run(c.installed()).unwrap();
    assert_eq!(apps[0].display_name, apps[1].display_name);
    assert_ne!(apps[0].id, apps[1].id);
    for data in [
        json!({"apps":[a,a]}),
        json!({"apps":[{"id":"ALL","name":"Same"}]}),
        json!({"apps":[{"id":"abc","name":""}]}),
    ] {
        fail(run(one(data).installed()), Error::Protocol)
    }
    let value = json!({"app":"any","name":"any_read","inputSchema":{},"extra":{"extension":true}});
    assert_eq!(
        run(one(value.clone()).describe("any", "read")).unwrap(),
        value
    );
    for (k, v) in [
        ("name", json!("all_read")),
        ("app", json!("all")),
        ("inputSchema", json!([])),
        ("outputSchema", Value::Null),
        ("description", json!(1)),
    ] {
        let mut renamed = value.clone();
        renamed[k] = v;
        fail(run(one(renamed).describe("any", "read")), Error::Protocol)
    }
}

#[test]
fn search_is_bounded_scoped_and_cannot_mix_ready_with_unavailable() {
    let a = json!({"app":"any","name":"any_read","arguments":[]});
    let off = json!({"matches":0,"tools":[],"unavailable":["Any"]});
    assert!(matches!(
        run(one(off).search("any", None, 2)).unwrap(),
        Search::Unavailable
    ));
    assert!(matches!(
        run(one(json!({"matches":0,"tools":[]})).search("any", None, 2)).unwrap(),
        Search::Ready { matches: 0, .. }
    ));
    for input in [
        json!({"matches":1,"tools":[]}),
        json!({"matches":0,"tools":[a]}),
        json!({"matches":1,"tools":[a],"unavailable":["Any"]}),
        json!({"matches":2,"tools":[a,a]}),
        json!({"matches":0,"tools":[],"unavailable":[]}),
        json!({"matches":0,"tools":[],"unavailable":["a","b"]}),
    ] {
        fail(run(one(input).search("any", None, 2)), Error::Protocol);
    }
    for (k, bad) in [
        ("arguments", json!(vec!["x"; 31])),
        ("arguments", json!([false])),
        ("app", json!("all")),
        ("name", json!("all_read")),
        ("name", json!("any_")),
        ("readOnly", json!(false)),
        ("description", json!("x".repeat(281))),
    ] {
        let mut row = a.clone();
        row[k] = bad;
        fail(
            run(one(json!({"matches":1,"tools":[row]})).search("any", None, 1)),
            Error::Protocol,
        )
    }
    for (local, direct) in [
        ("a".repeat(60), true),
        ("a".repeat(61), false),
        ("x.probe".into(), false),
        ("a_2".into(), true),
    ] {
        let row = json!({"app":"any","name":format!("any_{local}"),"arguments":["opt?"]});
        let Search::Ready { tools, matches } =
            run(one(json!({"matches":257,"tools":[row]})).search("any", Some(""), 1)).unwrap()
        else {
            panic!()
        };
        assert_eq!(tools[0].tool, local);
        assert_eq!(tools[0].portable, direct);
        assert_eq!(matches, 257);
    }
}

#[test]
fn verify_the_whole_selection_and_one_full_descriptor() {
    let app = contract::review();
    let catalog = parse(contract::BYTES).unwrap()["catalog"].clone();
    let digest = admetos_sdk::wire::arguments_hash(&json!({
        "protocol":"admetos.mcp.catalog.v1","appId":"field-notes","tools":catalog,
    }))
    .unwrap();
    let names = ["save", "get", "receipt"];
    let mut first = catalog[0].clone();
    first["app"] = json!("field-notes");
    first["name"] = json!("field-notes_get");
    let mut ok = rendered(first.clone());
    ok["_meta"] = json!({(CATALOG):{"catalogVersion":1,"appId":"field-notes","names":["get","receipt","save"],"digest":digest}});
    run(legacy(vec![rpc(2, ok.clone())]).require_page(&app, &names)).unwrap();
    for (key, bad) in [
        ("appId", json!("elsewhere")),
        ("names", json!(names)),
        ("names", json!(["get", "receipt"])),
        ("digest", json!(contract::PIN)),
        ("catalogVersion", json!(2)),
        ("other", json!(true)),
    ] {
        let mut r = ok.clone();
        r["_meta"][CATALOG][key] = bad;
        fail(
            run(legacy(vec![rpc(2, r)]).require_page(&app, &names)),
            Error::Conflict,
        )
    }
    first["extra"] = json!(true);
    let mut other = rendered(first);
    other["_meta"] = ok["_meta"].clone();
    fail(
        run(legacy(vec![rpc(2, other)]).require_page(&app, &names)),
        Error::Conflict,
    );
    ok.as_object_mut().unwrap().remove("_meta");
    fail(
        run(legacy(vec![rpc(2, ok)]).require_page(&app, &names)),
        Error::Conflict,
    );
}

#[test]
fn dropping_a_turn_cancels_the_owned_request() {
    struct Holding(Arc<AtomicUsize>);
    impl Transport for Holding {
        async fn post(&mut self, _: Post) -> Result<Reply, Error> {
            self.0.fetch_add(1, Ordering::SeqCst);
            std::future::pending().await
        }
    }
    let count = Arc::new(AtomicUsize::new(0));
    {
        let mut f = std::pin::pin!(Client::connect(
            Holding(count.clone()),
            "acme",
            Profile::PerRequest
        ));
        assert!(
            f.as_mut()
                .poll(&mut Context::from_waker(Waker::noop()))
                .is_pending()
        );
        assert_eq!(Arc::strong_count(&count), 2);
    }
    assert_eq!(Arc::strong_count(&count), 1);
    assert_eq!(count.load(Ordering::SeqCst), 1);
}
