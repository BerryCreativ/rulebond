#!/usr/bin/env bash
# Start a local validator with the Rulebond program preloaded (no deploy tx needed).
set -euo pipefail
cd "$(dirname "$0")/.."
PROGRAM_ID="$(solana address -k target/deploy/rulebond-keypair.json)"
exec solana-test-validator --reset --quiet --ledger .localnet/ledger \
  --upgradeable-program "$PROGRAM_ID" target/deploy/rulebond.so none
