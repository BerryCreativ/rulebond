//! Rulebond: commit a prediction market's resolution rules on Solana before trading,
//! keep every rule change as an append-only amendment, and settle with a bonded
//! proposal that anyone can challenge inside a fixed window.
use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("DG4jho3Ts5tCumahADQrYuj4NDqNHqACx5Yu2b8ZTBFq");

pub const MAX_URI_LEN: usize = 200;
pub const MAX_OUTCOMES: u8 = 16;
/// Final outcome an arbiter can choose when the market itself is invalid.
/// Both bonds are refunded.
pub const OUTCOME_VOID: u8 = 255;
pub const NONE_OUTCOME: u8 = 254;
pub const MAX_CHALLENGE_WINDOW: i64 = 30 * 24 * 60 * 60;
/// The arbiter has this many challenge windows, counted from the challenge, to rule.
/// After that anyone may expire the dispute and both bonds are refunded.
pub const ARBITER_WINDOWS: i64 = 2;

#[program]
pub mod rulebond {
    use super::*;

    /// Create a market's rule commitment. Called once, before trading opens.
    pub fn create_market(ctx: Context<CreateMarket>, market_id: u64, args: CreateMarketArgs) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(args.rules_uri.len() <= MAX_URI_LEN, RulebondError::UriTooLong);
        require!(
            args.outcome_count >= 2 && args.outcome_count <= MAX_OUTCOMES,
            RulebondError::BadOutcomeCount
        );
        require!(args.close_ts > now, RulebondError::CloseInPast);
        require!(args.resolve_by_ts > args.close_ts, RulebondError::BadResolveBy);
        require!(
            args.challenge_window > 0 && args.challenge_window <= MAX_CHALLENGE_WINDOW,
            RulebondError::BadChallengeWindow
        );
        require!(args.bond_lamports > 0, RulebondError::ZeroBond);
        require!(args.resolver != args.arbiter, RulebondError::ArbiterIsResolver);
        require!(
            args.resolver != Pubkey::default() && args.arbiter != Pubkey::default(),
            RulebondError::ZeroAddress
        );
        require!(args.rules_hash != [0u8; 32], RulebondError::EmptyHash);

        let m = &mut ctx.accounts.market;
        m.creator = ctx.accounts.creator.key();
        m.market_id = market_id;
        m.resolver = args.resolver;
        m.arbiter = args.arbiter;
        m.rules_hash = args.rules_hash;
        m.rules_uri = args.rules_uri;
        m.outcome_count = args.outcome_count;
        m.close_ts = args.close_ts;
        m.resolve_by_ts = args.resolve_by_ts;
        m.challenge_window = args.challenge_window;
        m.bond_lamports = args.bond_lamports;
        m.version = 1;
        m.state = MarketState::Open;
        m.created_ts = now;
        m.last_amended_ts = now;
        m.proposed_outcome = NONE_OUTCOME;
        m.challenge_outcome = NONE_OUTCOME;
        m.final_outcome = NONE_OUTCOME;
        m.bump = ctx.bumps.market;

        emit!(MarketCreated {
            market: m.key(),
            creator: m.creator,
            rules_hash: m.rules_hash,
            close_ts: m.close_ts,
        });
        Ok(())
    }

    /// Change the rules before close. The old and new hash are kept forever in an
    /// Amendment account, so traders can see what changed and when.
    pub fn amend_rules(
        ctx: Context<AmendRules>,
        new_rules_hash: [u8; 32],
        new_rules_uri: String,
        reason_hash: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let m = &mut ctx.accounts.market;
        require!(m.state == MarketState::Open, RulebondError::WrongState);
        require!(now < m.close_ts, RulebondError::AmendAfterClose);
        require!(new_rules_uri.len() <= MAX_URI_LEN, RulebondError::UriTooLong);
        require!(new_rules_hash != m.rules_hash, RulebondError::SameHash);
        require!(new_rules_hash != [0u8; 32], RulebondError::EmptyHash);

        let a = &mut ctx.accounts.amendment;
        a.market = m.key();
        a.version = m.version + 1;
        a.prev_rules_hash = m.rules_hash;
        a.new_rules_hash = new_rules_hash;
        a.new_rules_uri = new_rules_uri.clone();
        a.reason_hash = reason_hash;
        a.ts = now;
        a.bump = ctx.bumps.amendment;

        m.version = a.version;
        m.rules_hash = new_rules_hash;
        m.rules_uri = new_rules_uri;
        m.last_amended_ts = now;

        emit!(RulesAmended {
            market: m.key(),
            version: m.version,
            prev_rules_hash: a.prev_rules_hash,
            new_rules_hash,
        });
        Ok(())
    }

    /// Propose the outcome after close, with evidence, and post the bond.
    /// Only the resolver may propose until resolve_by_ts; after that anyone may.
    pub fn propose_outcome(
        ctx: Context<ProposeOutcome>,
        outcome: u8,
        evidence_hash: [u8; 32],
        evidence_uri: String,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let proposer = ctx.accounts.proposer.key();
        {
            let m = &ctx.accounts.market;
            require!(m.state == MarketState::Open, RulebondError::WrongState);
            require!(now >= m.close_ts, RulebondError::NotClosed);
            require!(outcome < m.outcome_count, RulebondError::BadOutcome);
            require!(evidence_uri.len() <= MAX_URI_LEN, RulebondError::UriTooLong);
            require!(
                proposer == m.resolver || now > m.resolve_by_ts,
                RulebondError::NotResolver
            );
            // The arbiter rules on disputes, so it must not be a party to one.
            require!(proposer != m.arbiter, RulebondError::ArbiterConflict);
        }
        let bond = ctx.accounts.market.bond_lamports;
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.proposer.to_account_info(),
                    to: ctx.accounts.market.to_account_info(),
                },
            ),
            bond,
        )?;
        let m = &mut ctx.accounts.market;
        m.state = MarketState::Proposed;
        m.proposer = proposer;
        m.proposed_outcome = outcome;
        m.evidence_hash = evidence_hash;
        m.evidence_uri = evidence_uri;
        m.proposed_ts = now;

        emit!(OutcomeProposed { market: m.key(), proposer, outcome, evidence_hash });
        Ok(())
    }

    /// Challenge a proposal inside the window by posting the same bond.
    pub fn challenge(
        ctx: Context<Challenge>,
        claimed_outcome: u8,
        evidence_hash: [u8; 32],
        evidence_uri: String,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let challenger = ctx.accounts.challenger.key();
        {
            let m = &ctx.accounts.market;
            require!(m.state == MarketState::Proposed, RulebondError::WrongState);
            require!(now < m.proposed_ts + m.challenge_window, RulebondError::WindowClosed);
            require!(challenger != m.proposer, RulebondError::SelfChallenge);
            require!(challenger != m.arbiter, RulebondError::ArbiterConflict);
            require!(
                claimed_outcome < m.outcome_count || claimed_outcome == OUTCOME_VOID,
                RulebondError::BadOutcome
            );
            require!(claimed_outcome != m.proposed_outcome, RulebondError::SameOutcome);
            require!(evidence_uri.len() <= MAX_URI_LEN, RulebondError::UriTooLong);
        }
        let bond = ctx.accounts.market.bond_lamports;
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.challenger.to_account_info(),
                    to: ctx.accounts.market.to_account_info(),
                },
            ),
            bond,
        )?;
        let m = &mut ctx.accounts.market;
        m.state = MarketState::Disputed;
        m.challenger = challenger;
        m.challenge_outcome = claimed_outcome;
        m.challenge_evidence_hash = evidence_hash;
        m.challenge_evidence_uri = evidence_uri;
        m.challenged_ts = now;

        emit!(OutcomeChallenged { market: m.key(), challenger, claimed_outcome, evidence_hash });
        Ok(())
    }

    /// Permissionless: after an unchallenged window, the proposal becomes final
    /// and the proposer's bond is returned.
    pub fn finalize(ctx: Context<Finalize>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let m = &mut ctx.accounts.market;
        require!(m.state == MarketState::Proposed, RulebondError::WrongState);
        require!(now >= m.proposed_ts + m.challenge_window, RulebondError::WindowOpen);
        let bond = m.bond_lamports;
        move_lamports(&m.to_account_info(), &ctx.accounts.proposer.to_account_info(), bond)?;
        m.state = MarketState::Final;
        m.final_outcome = m.proposed_outcome;
        m.finalized_ts = now;
        emit!(MarketFinalized { market: m.key(), final_outcome: m.final_outcome, disputed: false });
        Ok(())
    }

    /// Arbiter settles a dispute. Whoever was right gets both bonds.
    /// If the arbiter rules the market void, or for an outcome neither side claimed,
    /// each side gets its own bond back.
    pub fn arbitrate(ctx: Context<Arbitrate>, outcome: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let m = &mut ctx.accounts.market;
        require!(m.state == MarketState::Disputed, RulebondError::WrongState);
        require!(
            outcome < m.outcome_count || outcome == OUTCOME_VOID,
            RulebondError::BadOutcome
        );
        let bond = m.bond_lamports;
        let market_ai = m.to_account_info();
        let proposer_ai = ctx.accounts.proposer.to_account_info();
        let challenger_ai = ctx.accounts.challenger.to_account_info();
        // VOID, or a ruling for an outcome neither side claimed (a third option in
        // a multi-outcome market): nobody was right, so each side gets its bond back.
        if outcome == OUTCOME_VOID || (outcome != m.proposed_outcome && outcome != m.challenge_outcome) {
            move_lamports(&market_ai, &proposer_ai, bond)?;
            move_lamports(&market_ai, &challenger_ai, bond)?;
        } else if outcome == m.proposed_outcome {
            move_lamports(&market_ai, &proposer_ai, bond.checked_mul(2).ok_or(RulebondError::Insolvent)?)?;
        } else {
            move_lamports(&market_ai, &challenger_ai, bond.checked_mul(2).ok_or(RulebondError::Insolvent)?)?;
        }
        m.state = MarketState::Final;
        m.final_outcome = outcome;
        m.finalized_ts = now;
        emit!(MarketFinalized { market: m.key(), final_outcome: outcome, disputed: true });
        Ok(())
    }

    /// Permissionless escape hatch for a silent arbiter. Once the arbiter's time is up
    /// (ARBITER_WINDOWS challenge windows after the challenge), the dispute ends as VOID
    /// and each side gets its own bond back, so bonds are never locked forever.
    pub fn expire_dispute(ctx: Context<ExpireDispute>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let m = &mut ctx.accounts.market;
        require!(m.state == MarketState::Disputed, RulebondError::WrongState);
        let deadline = m
            .challenge_window
            .checked_mul(ARBITER_WINDOWS)
            .and_then(|w| m.challenged_ts.checked_add(w))
            .ok_or(RulebondError::Insolvent)?;
        require!(now >= deadline, RulebondError::DisputeOpen);
        let bond = m.bond_lamports;
        let market_ai = m.to_account_info();
        move_lamports(&market_ai, &ctx.accounts.proposer.to_account_info(), bond)?;
        move_lamports(&market_ai, &ctx.accounts.challenger.to_account_info(), bond)?;
        m.state = MarketState::Final;
        m.final_outcome = OUTCOME_VOID;
        m.finalized_ts = now;
        emit!(MarketFinalized { market: m.key(), final_outcome: OUTCOME_VOID, disputed: true });
        Ok(())
    }
}

fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    let rent_min = Rent::get()?.minimum_balance(from.data_len());
    let from_bal = from.lamports();
    require!(
        from_bal.checked_sub(amount).ok_or(RulebondError::Insolvent)? >= rent_min,
        RulebondError::Insolvent
    );
    **from.try_borrow_mut_lamports()? -= amount;
    **to.try_borrow_mut_lamports()? = to.lamports().checked_add(amount).ok_or(RulebondError::Insolvent)?;
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateMarketArgs {
    pub rules_hash: [u8; 32],
    pub rules_uri: String,
    pub outcome_count: u8,
    pub close_ts: i64,
    pub resolve_by_ts: i64,
    pub challenge_window: i64,
    pub bond_lamports: u64,
    pub resolver: Pubkey,
    pub arbiter: Pubkey,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum MarketState {
    Open,
    Proposed,
    Disputed,
    Final,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub creator: Pubkey,
    pub market_id: u64,
    pub resolver: Pubkey,
    pub arbiter: Pubkey,
    pub rules_hash: [u8; 32],
    #[max_len(200)]
    pub rules_uri: String,
    pub outcome_count: u8,
    pub close_ts: i64,
    pub resolve_by_ts: i64,
    pub challenge_window: i64,
    pub bond_lamports: u64,
    pub version: u16,
    pub state: MarketState,
    pub created_ts: i64,
    pub last_amended_ts: i64,
    pub proposer: Pubkey,
    pub proposed_outcome: u8,
    pub evidence_hash: [u8; 32],
    #[max_len(200)]
    pub evidence_uri: String,
    pub proposed_ts: i64,
    pub challenger: Pubkey,
    pub challenge_outcome: u8,
    pub challenge_evidence_hash: [u8; 32],
    #[max_len(200)]
    pub challenge_evidence_uri: String,
    pub challenged_ts: i64,
    pub final_outcome: u8,
    pub finalized_ts: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Amendment {
    pub market: Pubkey,
    pub version: u16,
    pub prev_rules_hash: [u8; 32],
    pub new_rules_hash: [u8; 32],
    #[max_len(200)]
    pub new_rules_uri: String,
    pub reason_hash: [u8; 32],
    pub ts: i64,
    pub bump: u8,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CreateMarket<'info> {
    #[account(
        init,
        payer = creator,
        space = 8 + Market::INIT_SPACE,
        seeds = [b"market", creator.key().as_ref(), &market_id.to_le_bytes()],
        bump
    )]
    pub market: Account<'info, Market>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AmendRules<'info> {
    #[account(mut, has_one = creator @ RulebondError::NotCreator)]
    pub market: Account<'info, Market>,
    #[account(
        init,
        payer = creator,
        space = 8 + Amendment::INIT_SPACE,
        seeds = [b"amend", market.key().as_ref(), &(market.version + 1).to_le_bytes()],
        bump
    )]
    pub amendment: Account<'info, Amendment>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ProposeOutcome<'info> {
    #[account(mut)]
    pub market: Account<'info, Market>,
    #[account(mut)]
    pub proposer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Challenge<'info> {
    #[account(mut)]
    pub market: Account<'info, Market>,
    #[account(mut)]
    pub challenger: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Finalize<'info> {
    #[account(mut, has_one = proposer @ RulebondError::WrongAccount)]
    pub market: Account<'info, Market>,
    /// CHECK: must equal market.proposer (has_one); only receives lamports.
    #[account(mut)]
    pub proposer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Arbitrate<'info> {
    #[account(
        mut,
        has_one = arbiter @ RulebondError::NotArbiter,
        has_one = proposer @ RulebondError::WrongAccount,
        has_one = challenger @ RulebondError::WrongAccount
    )]
    pub market: Account<'info, Market>,
    pub arbiter: Signer<'info>,
    /// CHECK: must equal market.proposer (has_one); only receives lamports.
    #[account(mut)]
    pub proposer: UncheckedAccount<'info>,
    /// CHECK: must equal market.challenger (has_one); only receives lamports.
    #[account(mut)]
    pub challenger: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ExpireDispute<'info> {
    #[account(
        mut,
        has_one = proposer @ RulebondError::WrongAccount,
        has_one = challenger @ RulebondError::WrongAccount
    )]
    pub market: Account<'info, Market>,
    /// CHECK: must equal market.proposer (has_one); only receives lamports.
    #[account(mut)]
    pub proposer: UncheckedAccount<'info>,
    /// CHECK: must equal market.challenger (has_one); only receives lamports.
    #[account(mut)]
    pub challenger: UncheckedAccount<'info>,
}

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub rules_hash: [u8; 32],
    pub close_ts: i64,
}
#[event]
pub struct RulesAmended {
    pub market: Pubkey,
    pub version: u16,
    pub prev_rules_hash: [u8; 32],
    pub new_rules_hash: [u8; 32],
}
#[event]
pub struct OutcomeProposed {
    pub market: Pubkey,
    pub proposer: Pubkey,
    pub outcome: u8,
    pub evidence_hash: [u8; 32],
}
#[event]
pub struct OutcomeChallenged {
    pub market: Pubkey,
    pub challenger: Pubkey,
    pub claimed_outcome: u8,
    pub evidence_hash: [u8; 32],
}
#[event]
pub struct MarketFinalized {
    pub market: Pubkey,
    pub final_outcome: u8,
    pub disputed: bool,
}

#[error_code]
pub enum RulebondError {
    #[msg("URI is longer than 200 bytes")]
    UriTooLong,
    #[msg("Outcome count must be 2 to 16")]
    BadOutcomeCount,
    #[msg("Close time must be in the future")]
    CloseInPast,
    #[msg("Resolve-by time must be after close")]
    BadResolveBy,
    #[msg("Challenge window must be 1 second to 30 days")]
    BadChallengeWindow,
    #[msg("Bond must be greater than zero")]
    ZeroBond,
    #[msg("Arbiter must be different from the resolver")]
    ArbiterIsResolver,
    #[msg("Rules hash is empty")]
    EmptyHash,
    #[msg("Only the market creator can do this")]
    NotCreator,
    #[msg("Market is not in the right state for this")]
    WrongState,
    #[msg("Rules cannot change after close")]
    AmendAfterClose,
    #[msg("New rules hash equals the current one")]
    SameHash,
    #[msg("Market has not closed yet")]
    NotClosed,
    #[msg("Outcome index is out of range")]
    BadOutcome,
    #[msg("Only the resolver can propose before the resolve-by time")]
    NotResolver,
    #[msg("Challenge window has closed")]
    WindowClosed,
    #[msg("Challenge window is still open")]
    WindowOpen,
    #[msg("Proposer cannot challenge their own proposal")]
    SelfChallenge,
    #[msg("Challenge must claim a different outcome")]
    SameOutcome,
    #[msg("Only the arbiter can do this")]
    NotArbiter,
    #[msg("Account does not match the market record")]
    WrongAccount,
    #[msg("Market account cannot cover this payout")]
    Insolvent,
    #[msg("Resolver and arbiter must not be the zero address")]
    ZeroAddress,
    #[msg("The arbiter cannot propose or challenge in its own market")]
    ArbiterConflict,
    #[msg("The arbiter still has time to rule on this dispute")]
    DisputeOpen,
}
