// Thin typed client over the Anchor program. Used by tests, the CLI and the demo.
import * as anchor from "@anchor-lang/core";
import { Program, BN } from "@anchor-lang/core";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import type { Rulebond } from "./idl/rulebond";
import { rulesHash, sha256 } from "./canonical";

export const OUTCOME_VOID = 255;

export interface MarketParams {
  marketId: number | bigint;
  rules: unknown;
  rulesUri: string;
  outcomeCount: number;
  closeTs: number;
  resolveByTs: number;
  challengeWindow: number;
  bondLamports: number | bigint;
  resolver: PublicKey;
  arbiter: PublicKey;
}

export function marketPda(programId: PublicKey, creator: PublicKey, marketId: number | bigint): PublicKey {
  const id = Buffer.alloc(8);
  id.writeBigUInt64LE(BigInt(marketId));
  return PublicKey.findProgramAddressSync([Buffer.from("market"), creator.toBuffer(), id], programId)[0];
}

export function amendmentPda(programId: PublicKey, market: PublicKey, version: number): PublicKey {
  const v = Buffer.alloc(2);
  v.writeUInt16LE(version);
  return PublicKey.findProgramAddressSync([Buffer.from("amend"), market.toBuffer(), v], programId)[0];
}

export const evidenceHash = async (evidence: string | Uint8Array) =>
  Array.from(await sha256(typeof evidence === "string" ? new TextEncoder().encode(evidence) : evidence));

export class RulebondClient {
  constructor(public program: Program<Rulebond>) {}
  get programId() {
    return this.program.programId;
  }

  async createMarket(creator: Keypair, p: MarketParams) {
    const market = marketPda(this.programId, creator.publicKey, p.marketId);
    const sig = await this.program.methods
      .createMarket(new BN(p.marketId.toString()), {
        rulesHash: Array.from(await rulesHash(p.rules)),
        rulesUri: p.rulesUri,
        outcomeCount: p.outcomeCount,
        closeTs: new BN(p.closeTs),
        resolveByTs: new BN(p.resolveByTs),
        challengeWindow: new BN(p.challengeWindow),
        bondLamports: new BN(p.bondLamports.toString()),
        resolver: p.resolver,
        arbiter: p.arbiter,
      })
      .accountsPartial({ market, creator: creator.publicKey, systemProgram: SystemProgram.programId })
      .signers([creator])
      .rpc();
    return { market, sig };
  }

  async amendRules(creator: Keypair, market: PublicKey, newRules: unknown, newUri: string, reason: string) {
    const m = await this.fetch(market);
    const amendment = amendmentPda(this.programId, market, m.version + 1);
    const sig = await this.program.methods
      .amendRules(Array.from(await rulesHash(newRules)), newUri, await evidenceHash(reason))
      .accountsPartial({ market, amendment, creator: creator.publicKey, systemProgram: SystemProgram.programId })
      .signers([creator])
      .rpc();
    return { amendment, sig };
  }

  async propose(proposer: Keypair, market: PublicKey, outcome: number, evidence: string, evidenceUri: string) {
    return this.program.methods
      .proposeOutcome(outcome, await evidenceHash(evidence), evidenceUri)
      .accountsPartial({ market, proposer: proposer.publicKey, systemProgram: SystemProgram.programId })
      .signers([proposer])
      .rpc();
  }

  async challenge(challenger: Keypair, market: PublicKey, claimed: number, evidence: string, evidenceUri: string) {
    return this.program.methods
      .challenge(claimed, await evidenceHash(evidence), evidenceUri)
      .accountsPartial({ market, challenger: challenger.publicKey, systemProgram: SystemProgram.programId })
      .signers([challenger])
      .rpc();
  }

  async finalize(market: PublicKey) {
    const m = await this.fetch(market);
    return this.program.methods.finalize().accountsPartial({ market, proposer: m.proposer }).rpc();
  }

  async arbitrate(arbiter: Keypair, market: PublicKey, outcome: number) {
    const m = await this.fetch(market);
    return this.program.methods
      .arbitrate(outcome)
      .accountsPartial({ market, arbiter: arbiter.publicKey, proposer: m.proposer, challenger: m.challenger })
      .signers([arbiter])
      .rpc();
  }

  /** Permissionless: after the arbiter's deadline passes, refund both bonds and mark the market VOID. */
  async expireDispute(market: PublicKey) {
    const m = await this.fetch(market);
    return this.program.methods
      .expireDispute()
      .accountsPartial({ market, proposer: m.proposer, challenger: m.challenger })
      .rpc();
  }

  fetch(market: PublicKey) {
    return this.program.account.market.fetch(market);
  }
}

export { anchor };
