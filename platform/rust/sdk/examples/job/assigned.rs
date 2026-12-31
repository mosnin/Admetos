//! Exercise both transports through the compiled starter.
use super::*;
use admetos_sdk::{
    auth::Resource,
    geometry::Address,
    mcp::http::Response,
    scope::{Scope, Scopes},
    status::Service,
    wire::MAX_INTEGER,
};
use std::cell::Cell;

fn http(service: &Service<'_>, token: &str, subject: Option<&str>, owner: &mut Owner) -> Response {
    post(token, subject, |input| {
        service.respond(input, target(), || Ok(MS), owner).unwrap()
    })
}

fn expect_error(response: Response, code: &str) {
    assert_eq!(response.status(), 200);
    let value = parse(response.body()).unwrap();
    let result = &value["result"];
    assert_eq!(result["isError"], true);
    assert_eq!(result["content"][0]["text"], code);
    assert!(result.get("structuredContent").is_none());
}

#[test]
fn rust_and_mcp_share_one_owner() {
    demonstrate()
}

#[test]
fn binding_cannot_expand_a_reviewed_product_or_agent_policy() {
    fn shareable<T: Send + Sync>() {}
    shareable::<Service<'static>>();
    let (backend, owner, tokens) = provision();
    let read = Scopes::of(&[Scope::ContextRead]);
    let both = Scopes::of(&[Scope::ContextRead, Scope::EventsSubscribe]);
    let view = |resource| Verifier::new(desk::ISSUER, resource, &tokens.public_keys, NOW).unwrap();
    for resource in [
        Resource::new("other-product", read).unwrap(),
        Resource::new(product::ID, Scopes::of(&[Scope::ContextWrite])).unwrap(),
        Resource::new(product::ID, both)
            .unwrap()
            .with_agents(both)
            .unwrap(),
    ] {
        assert!(backend.bind(&view(resource)).is_err());
    }
    let narrower = view(Resource::new(product::ID, read).unwrap());
    backend.bind(&narrower).unwrap();
    assert_eq!(owner.opened, 0);
}

#[test]
fn identical_keys_in_independent_verifiers_do_not_become_one_authority() {
    let (backend, mut owner, input) = provision();
    let independent = Verifier::new(
        desk::ISSUER,
        backend.resource().unwrap(),
        &input.public_keys,
        NOW,
    )
    .unwrap();
    let session = backend.bind(&independent).unwrap();
    assert!(matches!(
        session.read(&input.person, target(), || Ok(MS), &mut owner),
        Err(ReadError::Refused)
    ));
    expect_error(
        http(&session, &input.agent, Some(URN), &mut owner),
        "forbidden",
    );
    assert_eq!((owner.opened, owner.finished, owner.discarded), (2, 0, 2));
    assert_eq!(owner.desk.reads.get(), 0);
    assert_eq!(owner.budget.usage().unwrap().total, 0);
}

#[test]
fn retirement_in_the_shared_view_survives_a_rebind() {
    let (backend, mut owner, tokens) = provision();
    {
        let view = Arc::clone(&owner.desk.verifier);
        let service = backend.bind(&view).unwrap();
        assert!(
            service
                .read(&tokens.person, target(), || Ok(MS), &mut owner)
                .unwrap()
                .is_some()
        );
    }
    // All readers released their view. The owner can now refresh it.
    let writer = Arc::get_mut(&mut owner.desk.verifier).unwrap();
    writer.retire("conformance").unwrap();
    assert!(writer.refresh(&tokens.public_keys, NOW + 1).is_err());
    let view = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&view).unwrap();
    assert!(matches!(
        service.read(&tokens.agent, target(), || Ok(MS + 1000), &mut owner),
        Err(ReadError::Refused)
    ));
    assert_eq!(
        http(&service, &tokens.person, Some(URN), &mut owner).status(),
        401
    );
    assert_eq!(owner.opened, 1);
    assert_eq!(owner.budget.usage().unwrap().total, 0);
}

#[test]
fn assignment_and_pending_pressure_stop_before_the_owner() {
    let (backend, mut owner, input) = provision();
    let verifier = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&verifier).unwrap();
    let gate = owner.budget.clone();
    let kept: Vec<_> = (0..16).map(|_| gate.prepare().unwrap()).collect();
    assert!(matches!(
        service.read(
            &input.person,
            target(),
            || panic!("clock before capacity"),
            &mut owner
        ),
        Err(ReadError::Capacity)
    ));
    drop(kept);
    for invalid in [
        Address::new("org_another", URN).unwrap(),
        Address::new(desk::ORG, "urn:admetos:job-desk:task:report").unwrap(),
        Address::new(desk::ORG, "urn:admetos:elsewhere:job:report").unwrap(),
    ] {
        assert!(matches!(
            service.read(&input.person, invalid, || Ok(MS), &mut owner),
            Err(ReadError::Refused)
        ));
    }
    let other = "urn:admetos:job-desk:job:other";
    let _held = gate.enter(desk::ORG, other).unwrap();
    expect_error(
        http(&service, &input.agent, Some(other), &mut owner),
        "invalid_argument",
    );
    assert_eq!(owner.opened, 0);
    assert_eq!(gate.usage().unwrap().total, 1);
}

#[test]
fn a_held_record_stops_reads_and_visibility_before_the_owner() {
    let (backend, mut owner, input) = provision();
    let verifier = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&verifier).unwrap();
    let permit = owner.budget.enter(desk::ORG, URN).unwrap();
    for token in [&input.person, &input.agent] {
        assert!(matches!(
            service.read(token, target(), || Ok(MS), &mut owner),
            Err(ReadError::Capacity)
        ));
        expect_error(
            http(&service, token, Some(URN), &mut owner),
            "capacity_exhausted",
        );
        let list = http(&service, token, None, &mut owner);
        assert_eq!(list.status(), 503);
        assert!(list.body().is_empty());
    }
    assert_eq!(owner.opened, 0);
    assert_eq!(owner.budget.usage().unwrap().total, 1);
    drop(permit);
    let list = http(&service, &input.person, None, &mut owner);
    assert_eq!(
        parse(list.body()).unwrap()["result"]["tools"][0]["name"],
        "status"
    );
    assert_eq!(
        (owner.opened, owner.finished, owner.desk.reads.get()),
        (1, 1, 0)
    );
    assert_eq!(owner.budget.usage().unwrap().total, 0);
}

#[test]
fn required_attempt_and_agent_enrollment_apply_on_both_paths() {
    let (backend, mut owner, input) = provision();
    let verifier = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&verifier).unwrap();
    owner.desk.agent = None;
    assert!(matches!(
        service.read(&input.agent, target(), || Ok(MS), &mut owner),
        Err(ReadError::Refused)
    ));
    expect_error(
        http(&service, &input.agent, Some(URN), &mut owner),
        "forbidden",
    );
    owner.desk.expected_key = Some("private-attempt".into());
    assert!(matches!(
        service.read(&input.person, target(), || Ok(MS), &mut owner),
        Err(ReadError::Refused)
    ));
    expect_error(
        http(&service, &input.person, Some(URN), &mut owner),
        "forbidden",
    );
    assert_eq!(owner.desk.reads.get(), 0);
    assert_eq!((owner.opened, owner.finished, owner.discarded), (4, 0, 4));
    assert_eq!(owner.budget.usage().unwrap().total, 0);
}

#[test]
fn missing_and_present_rows_both_require_current_authority_and_finish() {
    for missing in [true, false] {
        for (revoke, confirm) in [(false, true), (false, false), (true, true)] {
            let (backend, mut owner, input) = provision();
            let verifier = Arc::clone(&owner.desk.verifier);
            let service = backend.bind(&verifier).unwrap();
            if missing {
                owner.desk.record = None;
            }
            if revoke {
                owner.desk.after_read = |s| s.live.set(false);
            }
            owner.confirm = confirm;
            let reply = service.read(&input.person, target(), || Ok(MS), &mut owner);
            owner.desk.live.set(true);
            let rpc = http(&service, &input.agent, Some(URN), &mut owner);
            if revoke {
                assert!(matches!(reply, Err(ReadError::Refused)));
                expect_error(rpc, "forbidden");
            } else if !confirm {
                assert!(matches!(reply, Err(ReadError::Uncertain)));
                assert_eq!(rpc.status(), 503);
                assert!(rpc.body().is_empty());
            } else if missing {
                assert!(reply.unwrap().is_none());
                expect_error(rpc, "not_found");
            } else {
                assert_eq!(reply.unwrap().unwrap().version(), 14);
                assert_eq!(
                    parse(rpc.body()).unwrap()["result"]["structuredContent"]["version"],
                    14
                );
            }
            assert_eq!(owner.desk.reads.get(), 2);
            assert_eq!(owner.finished, if confirm && !revoke { 2 } else { 0 });
            assert_eq!(owner.discarded + owner.finished, owner.opened);
            assert_eq!(owner.budget.usage().unwrap().total, 0);
        }
    }
}

#[test]
fn time_checks_cover_both_sides_of_the_owner() {
    let (backend, mut owner, inputs) = provision();
    let verifier = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&verifier).unwrap();
    for (times, loads) in [
        ([None, None, None], 0),
        ([Some(MAX_INTEGER + 1), None, None], 0),
        ([Some(MS), None, None], 0),
        ([Some(MS), Some(MS - 1), None], 0),
        ([Some(MS), Some(MS + 121_000), None], 0),
        ([Some(MS), Some(MS), None], 1),
        ([Some(MS), Some(MS + 1), Some(MS)], 1),
        ([Some(MS), Some(MS), Some(MS + 121_000)], 1),
    ] {
        let n = Cell::new(0);
        let clock = || {
            let i = n.get();
            n.set(i + 1);
            times[i].ok_or(Refused)
        };
        let before = owner.desk.reads.get();
        let result = service.read(&inputs.person, target(), clock, &mut owner);
        let expected = if loads == 0 {
            ReadError::Refused
        } else {
            ReadError::Uncertain
        };
        assert_eq!(result.err(), Some(expected));
        n.set(0);
        let reply = post(&inputs.agent, Some(URN), |incoming| {
            service
                .respond(incoming, target(), clock, &mut owner)
                .unwrap()
        });
        assert_eq!(reply.status(), 503);
        assert!(reply.body().is_empty());
        assert_eq!(owner.desk.reads.get() - before, 2 * loads);
        assert_eq!(owner.budget.usage().unwrap().total, 0);
    }
}

#[test]
fn an_expired_response_cannot_reveal_record_pressure() {
    let (backend, mut owner, inputs) = provision();
    let verifier = Arc::clone(&owner.desk.verifier);
    let service = backend.bind(&verifier).unwrap();
    let _busy = owner.budget.enter(desk::ORG, URN).unwrap();
    let samples = Cell::new(0);
    let deadline = || {
        samples.set(samples.get() + 1);
        if samples.get() == 3 {
            Err(Refused)
        } else {
            Ok(MS)
        }
    };
    assert!(matches!(
        service.read(&inputs.person, target(), deadline, &mut owner),
        Err(ReadError::Uncertain)
    ));
    assert_eq!(samples.replace(0), 3);
    let response = post(&inputs.agent, Some(URN), |post| {
        service
            .respond(post, target(), deadline, &mut owner)
            .unwrap()
    });
    assert_eq!(samples.get(), 3);
    assert_eq!(response.status(), 503);
    assert!(response.body().is_empty());
    assert_eq!((owner.opened, owner.budget.usage().unwrap().total), (0, 1));
}
