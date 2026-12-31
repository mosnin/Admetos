use super::*;
use admetos_sdk::{geometry::Address, installation::Grant, wire::MAX_INTEGER};
use desk::ORG;

#[test]
fn start_small() {
    demonstration()
}

#[test]
fn exact_public_pin_and_explicit_agent_opt_in() {
    let p = JOBS.propose().unwrap();
    assert_eq!(p.digest(), PIN);
    assert!(p.reviewed(&"1".repeat(64)).is_err());
    let mut private = JOBS;
    private.agents = false;
    let p = private.propose().unwrap();
    let contract = parse(p.contract().as_bytes()).unwrap();
    assert!(contract["manifest"]["auth"].get("agents").is_none());
    assert_eq!(contract["handlers"][0]["agents"], false);
    assert!(p.reviewed(PIN).is_err());
    let mut other = JOBS;
    other.states = &["failed", "running"];
    assert!(other.propose().unwrap().reviewed(PIN).is_err());
    let mut origin = JOBS;
    origin.origin = "https://other.example.org";
    assert!(origin.propose().unwrap().reviewed(PIN).is_err());
}

#[test]
fn product_ids_respect_exact_platform_reservations() {
    let ids: [&str; 14] =
        serde_json::from_str(include_str!("../../src/status/reserved-apps.v1.json")).unwrap();
    for id in ids {
        let mut job = JOBS;
        job.id = id;
        assert!(job.propose().is_err());
        let sibling = format!("{id}-desk");
        job.id = &sibling;
        assert!(job.propose().is_ok());
    }
}

#[test]
fn public_labels_are_bounded_and_origins_are_names() {
    for bad in [
        "https://",
        "https://a",
        "https://jobs.example.org:443",
        "https://user@jobs.org",
        "https://jobs.example.org/",
        "https://example.org?q",
        "https://jobs.example.org#login",
        "http://localhost",
        "https://127.0.0.1",
        "https://a..com",
        "https://.test",
        "https://a.-org",
    ] {
        let mut j = JOBS;
        j.origin = bad;
        assert!(j.propose().is_err());
    }
    for bad in [
        "a",
        "mcp",
        "events",
        "admetos",
        "drive",
        "accounts",
        "billing",
        "example__",
    ] {
        let mut j = JOBS;
        j.id = bad;
        assert!(j.propose().is_err());
    }
    for states in [
        &[][..],
        &["running", "running"],
        &["done?", &"x".repeat(43)],
        &["a"; 65],
    ] {
        let mut j = JOBS;
        j.states = states;
        assert!(j.propose().is_err());
    }
    let mut j = JOBS;
    j.collection = "../private";
    assert!(j.propose().is_err());
    j = JOBS;
    j.kind = "a:b";
    assert!(j.propose().is_err());
    j = JOBS;
    j.tool_description = " ";
    assert!(j.propose().is_err());
}

fn blocked(answer: Value) {
    assert_eq!(answer["isError"], true);
    assert!(answer.get("structuredContent").is_none());
    assert!(!answer.to_string().contains(URN));
}

#[test]
fn attempts_are_checked_before_loading_any_data() {
    let app = JOBS.propose().unwrap().reviewed(PIN).unwrap();
    let (mut store, _, bot) = setup(&app);
    store.agent = Some(bot.binding());
    store.expected_key = Some("read-attempt".into());
    let request = |args, key| lookup(&app, &store, &bot, args, key);
    for key in [
        None,
        Some("a2"),
        Some(""),
        Some("adm.r1.invalid"),
        Some("x\ny"),
    ] {
        blocked(request(json!({"urn":URN}), key))
    }
    let key = Some("read-attempt");
    for args in [
        json!({}),
        json!({"urn":URN,"from":"agent"}),
        json!({"urn":"urn:admetos:job-desk:job:other"}),
    ] {
        blocked(request(args, key));
    }
    assert_eq!(store.reads.get(), 0);
    assert_eq!(
        request(json!({"urn":URN}), key)["structuredContent"]["state"],
        "running"
    );
    blocked(request(json!({"urn":URN}), key));
    assert_eq!(store.reads.get(), 1);
}

#[test]
fn recheck_transaction_before_exposing_even_absence() {
    let app = JOBS.propose().unwrap().reviewed(PIN).unwrap();
    let (mut store, who, _) = setup(&app);
    for i in 0..11 {
        let mut r = admetos_sdk::status::Row {
            address: target(),
            installation_id: "demo-grant-1",
            state: "running",
            version: 14,
        };
        store.after_read = |_| {};
        store.clock.set(NOW * 1000 + 1);
        store.live.set(true);
        match i {
            0 => r.address = Address::new("org_test0002", URN).unwrap(),
            1 => r.address = Address::new(ORG, "urn:admetos:job-desk:job:other").unwrap(),
            2 => r.installation_id = "earlier-grant",
            3 => r.state = "internal",
            4 => r.version = 0,
            5 => r.version = MAX_INTEGER + 1,
            6 | 7 => store.after_read = |s| s.live.set(false),
            8 => store.after_read = |s| s.clock.set(NOW * 1000 + 60_000),
            9 => store.after_read = |s| s.clock.set(NOW * 1000),
            _ => store.grant = Grant::new("demo-grant-1", 2).unwrap(),
        }
        store.record = (i != 7).then_some(r);
        let reply = lookup(&app, &store, &who, json!({"urn":URN}), None);
        assert_eq!(reply["content"][0]["text"], "forbidden");
        blocked(reply);
    }
    assert_eq!(store.reads.get(), 10);
}

mod transactions {
    use super::*;
    use admetos_sdk::{
        access::Request,
        auth::Refused,
        mcp::Closed,
        status::{Source, Store, Transaction},
    };

    #[derive(Default, Debug, PartialEq)]
    struct Counts {
        opened: usize,
        finished: usize,
        rolled_back: usize,
    }
    struct Pool {
        db: Desk,
        counts: Counts,
        available: bool,
        confirm: bool,
    }
    struct Guard<'a> {
        owner: &'a mut Pool,
        settled: bool,
    }
    impl Store for Pool {
        type Read<'a> = Guard<'a>;
        fn begin(&mut self, r: &Request<'_>) -> Result<Self::Read<'_>, Refused> {
            assert_eq!(r.address(), target());
            if !self.available {
                return Err(Refused);
            }
            self.counts.opened += 1;
            Ok(Guard {
                owner: self,
                settled: false,
            })
        }
    }
    impl Transaction for Guard<'_> {
        fn view(&self) -> &impl Source {
            &self.owner.db
        }
        fn finish(mut self) -> Result<(), Refused> {
            if !self.owner.confirm {
                return Err(Refused);
            }
            self.owner.counts.finished += 1;
            self.settled = true;
            Ok(())
        }
    }
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            if !self.settled {
                self.owner.counts.rolled_back += 1
            }
        }
    }
    fn request(
        app: &App<'_>,
        pool: &mut Pool,
        p: &Principal,
        args: Option<Value>,
    ) -> Result<Value, Closed> {
        let mut endpoint = app.deferred(pool, target()).unwrap();
        let mut session = Session::new(app.catalog(), Profile::PerRequest, p).unwrap();
        let mut rpc = json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{
          "io.modelcontextprotocol/protocolVersion":"2026-07-28",
          "io.modelcontextprotocol/clientCapabilities":{}
        }}});
        if let Some(body) = args {
            rpc["method"] = json!("tools/call");
            rpc["params"]["name"] = json!("status");
            rpc["params"]["arguments"] = body;
        }
        let bytes = session
            .process(p, &serde_json::to_vec(&rpc).unwrap(), &mut endpoint)?
            .unwrap();
        Ok(parse(&bytes).unwrap()["result"].take())
    }
    fn pool(db: Desk) -> Pool {
        Pool {
            db,
            counts: Counts::default(),
            available: true,
            confirm: true,
        }
    }
    #[test]
    fn lazy_read_opens_after_validation_and_releases_every_guard() {
        let app = JOBS.propose().unwrap().reviewed(PIN).unwrap();
        let (db, user, bot) = setup(&app);
        let mut store = pool(db);
        let send = |s: &mut Pool, args| request(&app, s, &user, Some(args));
        for bad in [
            json!({}),
            json!({"urn":"urn:admetos:job-desk:job:peer"}),
            json!({"urn":URN,"extra":1}),
        ] {
            blocked(send(&mut store, bad).unwrap());
        }
        let args = json!({"urn":URN});
        store.available = false;
        blocked(send(&mut store, args.clone()).unwrap());
        assert_eq!(store.counts, Counts::default());
        store.available = true;
        assert!(request(&app, &mut store, &user, None).unwrap()["tools"].is_array());
        assert_eq!(store.db.reads.get(), 0);
        blocked(request(&app, &mut store, &bot, Some(args.clone())).unwrap());
        assert_eq!(store.db.reads.get(), 0);
        assert_eq!(
            send(&mut store, args.clone()).unwrap()["structuredContent"]["version"],
            14
        );
        store.db.live.set(false);
        blocked(send(&mut store, args).unwrap());
        assert_eq!(store.db.reads.get(), 1);
        assert_eq!(
            store.counts,
            Counts {
                opened: 4,
                finished: 2,
                rolled_back: 2
            }
        );
    }
    #[test]
    fn suppress_results_if_the_owner_cannot_finalize() {
        let app = JOBS.propose().unwrap().reviewed(PIN).unwrap();
        let (db, user, _) = setup(&app);
        let mut store = pool(db);
        store.confirm = false;
        let args = Some(json!({"urn":URN}));
        assert_eq!(request(&app, &mut store, &user, None), Err(Closed));
        assert_eq!(request(&app, &mut store, &user, args.clone()), Err(Closed));
        store.db.record = None;
        assert_eq!(request(&app, &mut store, &user, args.clone()), Err(Closed));
        store.confirm = true;
        let missing = request(&app, &mut store, &user, args).unwrap();
        assert_eq!(missing["content"][0]["text"], "not_found");
        assert_eq!(
            store.counts,
            Counts {
                opened: 4,
                finished: 1,
                rolled_back: 3
            }
        );
        assert_eq!(store.db.reads.get(), 3);
    }
}
