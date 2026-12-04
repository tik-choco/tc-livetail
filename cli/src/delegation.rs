use crate::protocol::{decode, did_key};
use ed25519_dalek::Signature;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const CLOCK_SKEW: Duration = Duration::minutes(5);
const MAX_TTL: Duration = Duration::days(400);

// Declaration order is the canonical JSON order used by mistl and mistseed.
#[derive(Deserialize, Serialize)]
struct Claims {
    exp: String,
    iat: String,
    leaf: String,
    root: String,
    v: u8,
}

#[derive(Deserialize)]
struct Delegation {
    #[serde(flatten)]
    claims: Claims,
    sig: String,
}

pub(crate) fn root(value: Value, leaf: &str, at_ms: u64) -> Option<String> {
    let Delegation { claims, sig } = serde_json::from_value(value).ok()?;
    if claims.v != 1 || claims.leaf != leaf || claims.root == leaf {
        return None;
    }
    let key = did_key(&claims.root)?;
    let start = OffsetDateTime::parse(&claims.iat, &Rfc3339).ok()?;
    let end = OffsetDateTime::parse(&claims.exp, &Rfc3339).ok()?;
    let now = OffsetDateTime::from_unix_timestamp_nanos(i128::from(at_ms) * 1_000_000).ok()?;
    if start >= end || end - start > MAX_TTL || start - now > CLOCK_SKEW || now - end > CLOCK_SKEW {
        return None;
    }
    let signature = Signature::from_bytes(&decode(&sig).ok()?);
    key.verify_strict(&serde_json::to_vec(&claims).ok()?, &signature)
        .ok()?;
    Some(claims.root)
}
