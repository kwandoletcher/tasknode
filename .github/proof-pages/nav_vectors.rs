//! Prints what postfiatl1v2's own code computes for the NAV transactions and
//! FastPay records in a JSON file: transaction IDs, and the hash validators sign.
//! usage: nav_vectors GENESIS.json INPUT.json
use postfiat_types::{root_accounts::ChainHash, FastPayVersionFenceV1, Genesis, SignedAssetTransaction};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let read = |n| std::fs::read_to_string(std::env::args_os().nth(n).expect("path"));
    let mut genesis: Genesis = serde_json::Deserializer::from_str(&read(1)?)
        .into_iter()
        .next()
        .ok_or("genesis")??;
    let input: serde_json::Value = serde_json::from_str(&read(2)?)?;
    let list = |key: &str| input[key].as_array().cloned().unwrap_or_default();
    for row in list("transactions") {
        let tx: SignedAssetTransaction = serde_json::from_value(row["tx"].clone())?;
        println!("{} {}", postfiat_execution::asset_transaction_tx_id(&tx), row["name"].as_str().ok_or("name")?);
    }
    let payload = input["payload_hash"].as_str().ok_or("payload_hash")?;
    let receipts: Vec<String> = serde_json::from_value(input["receipt_ids"].clone())?;
    for row in list("fastpay") {
        let hash: ChainHash = serde_json::from_value(row["chain_hash"].clone())?;
        let records: Vec<FastPayVersionFenceV1> = serde_json::from_value(row["records"].clone())?;
        genesis.root_account_hash = Some(hash);
        println!("{} {}", postfiat_node::finality_payload_commitment(&genesis, payload, &receipts, &records)?, row["name"].as_str().ok_or("name")?);
    }
    Ok(())
}
