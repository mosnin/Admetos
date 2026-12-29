//! Inspect an observed application tool without admitting it to the server.
//!
//! The policy must come from the reviewed manifest. The descriptor must
//! come from a single caller's unqualified tools/list response. Never join
//! callers, fill omitted fields, or reconstruct authority from this report.
use super::*;

/// Necessary properties of the v1 application record profile. Even an
/// exact descriptor still needs a qualified owner, a pinned export, a
/// checked handler, product approval and runtime tests for both actors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub struct DescriptorReview {
    /// The target is a required string in an object under the exact declared argument.
    /// Its runtime meaning, including URN support, requires product-specific tests.
    pub required_target: bool,
    /// Input rejects extra keys and excludes transport mirrors.
    pub closed_input: bool,
    /// The descriptor declares an object result.
    pub object_output: bool,
    /// The explicit scopes are local and include the required record permission.
    pub record_scopes: bool,
    /// All required descriptor fields and hints match the v1 record profile.
    /// Writes still require a separate binding for the operation key and preconditions.
    pub profile_fields: bool,
}

/// Check one declared record policy and one observed listing entry. Pass
/// JSON that has already been bounded and parsed by [crate::wire::parse].
/// Mismatched tools or other policy profiles return an error.
pub fn review_descriptor(policy: &Value, item: &Value) -> Result<DescriptorReview, InvalidMessage> {
    let read = match policy_fit(policy) {
        PolicyFit::Read => true,
        PolicyFit::Write => false,
        _ => return Err(InvalidMessage),
    };
    if policy["name"] != item["name"] {
        return Err(InvalidMessage);
    }
    let target = policy["target"]["argument"]
        .as_str()
        .ok_or(InvalidMessage)?;
    let input = &item["inputSchema"];
    let required_target = input["type"] == "object" && string_field(input, target);
    let closed_input =
        input["type"] == "object" && input["additionalProperties"] == false && no_mirrors(input);
    let object_output = item["outputSchema"]["type"] == "object";
    let scopes = &item["_meta"]["com.admetos/scopes"];
    let required = if read {
        Scope::ContextRead
    } else {
        Scope::ContextWrite
    };
    let record_scopes = permissions(scopes).is_some_and(|s| {
        s.contains(required)
            && s.iter()
                .all(|v| matches!(v, Scope::ContextRead | Scope::ContextWrite))
    });
    let profile_fields = required_target
        && closed_input
        && object_output
        && record_scopes
        && exact(
            item,
            &[
                "name",
                "description",
                "inputSchema",
                "outputSchema",
                "annotations",
                "_meta",
            ],
        )
        && item["description"].is_string()
        && item["annotations"]
            == json!({"readOnlyHint":read,"destructiveHint":false,"openWorldHint":false})
        && item["_meta"] == json!({"com.admetos/scopes":scopes,"com.admetos/tool-error":1});
    Ok(DescriptorReview {
        required_target,
        closed_input,
        object_output,
        record_scopes,
        profile_fields,
    })
}
