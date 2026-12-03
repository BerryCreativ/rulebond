/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/rulebond.json`.
 */
export type Rulebond = {
  "address": "DG4jho3Ts5tCumahADQrYuj4NDqNHqACx5Yu2b8ZTBFq",
  "metadata": {
    "name": "rulebond",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Rulebond: locked rules and bonded, challengeable resolution for Solana prediction markets"
  },
  "instructions": [
    {
      "name": "amendRules",
      "docs": [
        "Change the rules before close. The old and new hash are kept forever in an",
        "Amendment account, so traders can see what changed and when."
      ],
      "discriminator": [
        142,
        4,
        165,
        222,
        129,
        10,
        144,
        202
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "amendment",
          "writable": true
        },
        {
          "name": "creator",
          "writable": true,
          "signer": true,
          "relations": [
            "market"
          ]
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "newRulesHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "newRulesUri",
          "type": "string"
        },
        {
          "name": "reasonHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "arbitrate",
      "docs": [
        "Arbiter settles a dispute. Whoever was right gets both bonds.",
        "If the arbiter rules the market void, or for an outcome neither side claimed,",
        "each side gets its own bond back."
      ],
      "discriminator": [
        105,
        91,
        110,
        150,
        216,
        11,
        142,
        142
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "arbiter",
          "signer": true,
          "relations": [
            "market"
          ]
        },
        {
          "name": "proposer",
          "writable": true,
          "relations": [
            "market"
          ]
        },
        {
          "name": "challenger",
          "writable": true,
          "relations": [
            "market"
          ]
        }
      ],
      "args": [
        {
          "name": "outcome",
          "type": "u8"
        }
      ]
    },
    {
      "name": "challenge",
      "docs": [
        "Challenge a proposal inside the window by posting the same bond."
      ],
      "discriminator": [
        16,
        107,
        14,
        39,
        244,
        150,
        81,
        187
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "challenger",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "claimedOutcome",
          "type": "u8"
        },
        {
          "name": "evidenceHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "evidenceUri",
          "type": "string"
        }
      ]
    },
    {
      "name": "createMarket",
      "docs": [
        "Create a market's rule commitment. Called once, before trading opens."
      ],
      "discriminator": [
        103,
        226,
        97,
        235,
        200,
        188,
        251,
        254
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "creator"
              },
              {
                "kind": "arg",
                "path": "marketId"
              }
            ]
          }
        },
        {
          "name": "creator",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "marketId",
          "type": "u64"
        },
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "createMarketArgs"
            }
          }
        }
      ]
    },
    {
      "name": "expireDispute",
      "docs": [
        "Permissionless escape hatch for a silent arbiter. Once the arbiter's time is up",
        "(ARBITER_WINDOWS challenge windows after the challenge), the dispute ends as VOID",
        "and each side gets its own bond back, so bonds are never locked forever."
      ],
      "discriminator": [
        241,
        116,
        178,
        182,
        234,
        173,
        61,
        120
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "proposer",
          "writable": true,
          "relations": [
            "market"
          ]
        },
        {
          "name": "challenger",
          "writable": true,
          "relations": [
            "market"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "finalize",
      "docs": [
        "Permissionless: after an unchallenged window, the proposal becomes final",
        "and the proposer's bond is returned."
      ],
      "discriminator": [
        171,
        61,
        218,
        56,
        127,
        115,
        12,
        217
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "proposer",
          "writable": true,
          "relations": [
            "market"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "proposeOutcome",
      "docs": [
        "Propose the outcome after close, with evidence, and post the bond.",
        "Only the resolver may propose until resolve_by_ts; after that anyone may."
      ],
      "discriminator": [
        147,
        78,
        55,
        89,
        179,
        236,
        26,
        248
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "proposer",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "outcome",
          "type": "u8"
        },
        {
          "name": "evidenceHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "evidenceUri",
          "type": "string"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "amendment",
      "discriminator": [
        214,
        218,
        178,
        228,
        182,
        23,
        55,
        17
      ]
    },
    {
      "name": "market",
      "discriminator": [
        219,
        190,
        213,
        55,
        0,
        227,
        198,
        154
      ]
    }
  ],
  "events": [
    {
      "name": "marketCreated",
      "discriminator": [
        88,
        184,
        130,
        231,
        226,
        84,
        6,
        58
      ]
    },
    {
      "name": "marketFinalized",
      "discriminator": [
        83,
        62,
        66,
        204,
        37,
        76,
        234,
        179
      ]
    },
    {
      "name": "outcomeChallenged",
      "discriminator": [
        34,
        154,
        172,
        36,
        33,
        234,
        178,
        85
      ]
    },
    {
      "name": "outcomeProposed",
      "discriminator": [
        100,
        79,
        89,
        60,
        234,
        81,
        68,
        43
      ]
    },
    {
      "name": "rulesAmended",
      "discriminator": [
        131,
        35,
        161,
        31,
        40,
        183,
        218,
        71
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "uriTooLong",
      "msg": "URI is longer than 200 bytes"
    },
    {
      "code": 6001,
      "name": "badOutcomeCount",
      "msg": "Outcome count must be 2 to 16"
    },
    {
      "code": 6002,
      "name": "closeInPast",
      "msg": "Close time must be in the future"
    },
    {
      "code": 6003,
      "name": "badResolveBy",
      "msg": "Resolve-by time must be after close"
    },
    {
      "code": 6004,
      "name": "badChallengeWindow",
      "msg": "Challenge window must be 1 second to 30 days"
    },
    {
      "code": 6005,
      "name": "zeroBond",
      "msg": "Bond must be greater than zero"
    },
    {
      "code": 6006,
      "name": "arbiterIsResolver",
      "msg": "Arbiter must be different from the resolver"
    },
    {
      "code": 6007,
      "name": "emptyHash",
      "msg": "Rules hash is empty"
    },
    {
      "code": 6008,
      "name": "notCreator",
      "msg": "Only the market creator can do this"
    },
    {
      "code": 6009,
      "name": "wrongState",
      "msg": "Market is not in the right state for this"
    },
    {
      "code": 6010,
      "name": "amendAfterClose",
      "msg": "Rules cannot change after close"
    },
    {
      "code": 6011,
      "name": "sameHash",
      "msg": "New rules hash equals the current one"
    },
    {
      "code": 6012,
      "name": "notClosed",
      "msg": "Market has not closed yet"
    },
    {
      "code": 6013,
      "name": "badOutcome",
      "msg": "Outcome index is out of range"
    },
    {
      "code": 6014,
      "name": "notResolver",
      "msg": "Only the resolver can propose before the resolve-by time"
    },
    {
      "code": 6015,
      "name": "windowClosed",
      "msg": "Challenge window has closed"
    },
    {
      "code": 6016,
      "name": "windowOpen",
      "msg": "Challenge window is still open"
    },
    {
      "code": 6017,
      "name": "selfChallenge",
      "msg": "Proposer cannot challenge their own proposal"
    },
    {
      "code": 6018,
      "name": "sameOutcome",
      "msg": "Challenge must claim a different outcome"
    },
    {
      "code": 6019,
      "name": "notArbiter",
      "msg": "Only the arbiter can do this"
    },
    {
      "code": 6020,
      "name": "wrongAccount",
      "msg": "Account does not match the market record"
    },
    {
      "code": 6021,
      "name": "insolvent",
      "msg": "Market account cannot cover this payout"
    },
    {
      "code": 6022,
      "name": "zeroAddress",
      "msg": "Resolver and arbiter must not be the zero address"
    },
    {
      "code": 6023,
      "name": "arbiterConflict",
      "msg": "The arbiter cannot propose or challenge in its own market"
    },
    {
      "code": 6024,
      "name": "disputeOpen",
      "msg": "The arbiter still has time to rule on this dispute"
    }
  ],
  "types": [
    {
      "name": "amendment",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "version",
            "type": "u16"
          },
          {
            "name": "prevRulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "newRulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "newRulesUri",
            "type": "string"
          },
          {
            "name": "reasonHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "ts",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "createMarketArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "rulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "rulesUri",
            "type": "string"
          },
          {
            "name": "outcomeCount",
            "type": "u8"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "resolveByTs",
            "type": "i64"
          },
          {
            "name": "challengeWindow",
            "type": "i64"
          },
          {
            "name": "bondLamports",
            "type": "u64"
          },
          {
            "name": "resolver",
            "type": "pubkey"
          },
          {
            "name": "arbiter",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "market",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "resolver",
            "type": "pubkey"
          },
          {
            "name": "arbiter",
            "type": "pubkey"
          },
          {
            "name": "rulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "rulesUri",
            "type": "string"
          },
          {
            "name": "outcomeCount",
            "type": "u8"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "resolveByTs",
            "type": "i64"
          },
          {
            "name": "challengeWindow",
            "type": "i64"
          },
          {
            "name": "bondLamports",
            "type": "u64"
          },
          {
            "name": "version",
            "type": "u16"
          },
          {
            "name": "state",
            "type": {
              "defined": {
                "name": "marketState"
              }
            }
          },
          {
            "name": "createdTs",
            "type": "i64"
          },
          {
            "name": "lastAmendedTs",
            "type": "i64"
          },
          {
            "name": "proposer",
            "type": "pubkey"
          },
          {
            "name": "proposedOutcome",
            "type": "u8"
          },
          {
            "name": "evidenceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "evidenceUri",
            "type": "string"
          },
          {
            "name": "proposedTs",
            "type": "i64"
          },
          {
            "name": "challenger",
            "type": "pubkey"
          },
          {
            "name": "challengeOutcome",
            "type": "u8"
          },
          {
            "name": "challengeEvidenceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "challengeEvidenceUri",
            "type": "string"
          },
          {
            "name": "challengedTs",
            "type": "i64"
          },
          {
            "name": "finalOutcome",
            "type": "u8"
          },
          {
            "name": "finalizedTs",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "marketCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "rulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "closeTs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "marketFinalized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "finalOutcome",
            "type": "u8"
          },
          {
            "name": "disputed",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "marketState",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "open"
          },
          {
            "name": "proposed"
          },
          {
            "name": "disputed"
          },
          {
            "name": "final"
          }
        ]
      }
    },
    {
      "name": "outcomeChallenged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "challenger",
            "type": "pubkey"
          },
          {
            "name": "claimedOutcome",
            "type": "u8"
          },
          {
            "name": "evidenceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "outcomeProposed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "proposer",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "evidenceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "rulesAmended",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "version",
            "type": "u16"
          },
          {
            "name": "prevRulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "newRulesHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    }
  ]
};
