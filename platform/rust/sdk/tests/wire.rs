//! Platform vectors plus defensive tests of bounded parsing.
use admetos_sdk::{
    geometry::{Address, AppId, Geometry},
    routing,
    wire::{MAX_BYTES, arguments_hash, canonical, parse},
};
use serde_json::{Value, json};

fn fixtures() -> Value {
    serde_json::from_str(include_str!("fixtures/interop.json")).unwrap()
}

#[test]
fn canonical_utf16_strings_and_ecmascript_numbers() {
    let v = fixtures();
    let samples = v["json"].as_array().unwrap();
    assert_eq!(samples.len(), 13);
    for row in samples {
        let value = &row["value"];
        assert_eq!(
            canonical(value).unwrap(),
            row["canonical"],
            "{}",
            row["name"]
        );
        assert_eq!(
            arguments_hash(value).unwrap(),
            row["digest"],
            "{}",
            row["name"]
        );
    }
    assert_eq!(
        canonical(&json!([-0.0, 1.0, 1.2345678901234567, f64::from_bits(1)])).unwrap(),
        "[0,1,1.2345678901234567,5e-324]"
    );
    assert!(canonical(&json!(9_007_199_254_740_992_u64)).is_err());
}

#[test]
fn every_address_including_utf16_collisions() {
    let g = Geometry::new(1, 12, &[]).unwrap();
    let v = fixtures();
    let samples = v["placement"].as_array().unwrap();
    assert_eq!(samples.len(), 8);
    for row in samples {
        let address = Address::new(
            row["orgId"].as_str().unwrap(),
            row["subject"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(address.home().get(), row["home"]);
        assert_eq!(address.home().to_string(), row["name"]);
        assert_eq!(g.route(address).cell().to_string(), row["cell"]);
    }
}

#[test]
fn inbound_messages_obey_the_byte_depth_count_and_unicode_limits() {
    for bad in [
        r#"{"sensitive": 1, "s\u0065nsitive": 2}"#,
        r#"{"x":[{"a":2,"a":3}]}"#,
        "true false",
        r#""\ud800""#,
        r#""\udcff""#,
        r#"{"$serde_json::private::Number":3}"#,
        "9007199254740992",
        "-9007199254740992",
        "1e21",
        "1e1000",
        "000",
        "[1,]",
        "",
    ] {
        let error = parse(bad.as_bytes()).unwrap_err();
        assert_eq!(error.to_string(), "Invalid Admetos message");
        assert_eq!(format!("{error:?}"), "InvalidMessage");
    }
    assert!(parse(&[b'"', 0x80, b'"']).is_err());
    assert_eq!(
        parse(br#"["\ud83d\udca1",-9007199254740991]"#).unwrap(),
        json!(["💡", -9_007_199_254_740_991_i64])
    );
    let near = format!("\"{}\"", "a".repeat(MAX_BYTES - 2));
    let val = parse(near.as_bytes()).unwrap();
    assert_eq!(canonical(&val).unwrap(), near);
    assert!(parse(format!("{near} ").as_bytes()).is_err());
    assert!(canonical(&json!("\t".repeat(MAX_BYTES / 2))).is_err());
    assert!(canonical(&json!({"$serde_json::private::Number":3})).is_err());
    let nest = |depth| format!("{}0{}", "[".repeat(depth), "]".repeat(depth));
    assert!(parse(nest(48).as_bytes()).is_ok());
    assert!(parse(nest(49).as_bytes()).is_err());
    let many = |count| format!("[{}0]", "0,".repeat(count - 1));
    assert!(parse(many(99_999usize).as_bytes()).is_ok());
    assert!(parse(many(100_000usize).as_bytes()).is_err());
    assert!(canonical(&Value::Array(vec![json!(1); 100_000])).is_err());
}

#[test]
fn all_layout_partition_and_review_cases() {
    let v = fixtures();
    let mut count = 0;
    let app = AppId::new("demo").unwrap();
    for row in v["contracts"].as_array().unwrap() {
        let obj = &parse(serde_json::to_string(&row["value"]).unwrap().as_bytes()).unwrap();
        let accepted = match row["schema"].as_str().unwrap() {
            "cell-layout.v1.schema.json" => routing::layout(obj)
                .map(|g| {
                    assert_eq!(routing::layout_json(&g), *obj);
                })
                .is_ok(),
            "layout-entry.v1.schema.json" => routing::reviewed(obj, app, "production", 8)
                .map(|_| {
                    assert!(routing::reviewed(obj, app, "staging", 8).is_err());
                    assert!(routing::reviewed(obj, app, "production", 7).is_err());
                    assert!(
                        routing::reviewed(obj, AppId::new("other").unwrap(), "production", 8)
                            .is_err()
                    );
                })
                .is_ok(),
            "range-partition.v1.schema.json" => routing::partition(obj)
                .map(|d| {
                    assert_eq!(routing::partition_json(&d), *obj);
                })
                .is_ok(),
            _ => continue,
        };
        assert_eq!(accepted, row["runtime"], "{}", row["name"]);
        count += 1;
    }
    assert_eq!(count, 17);
}

#[test]
fn unknown_fields_and_boundaries_are_rejected() {
    let mut v = routing::layout_json(&Geometry::default());
    v["other"] = json!(false);
    assert!(routing::layout(&v).is_err());
    for boundary in [
        json!({"home":1,"id":"xyz"}),
        json!({"home":1,"orgId":null}),
        json!({"home":1,"orgId":null,"subject":null}),
        json!({"home":4294967296_u64}),
    ] {
        let v = json!({"rangeVersion":1,"prefix":"","appId":"demo","boundaries":[boundary]});
        assert!(routing::partition(&v).is_err());
    }
    for bad in [json!(null), json!([1]), json!(1), json!({})] {
        assert!(routing::layout(&bad).is_err());
        assert!(routing::partition(&bad).is_err());
    }
}
