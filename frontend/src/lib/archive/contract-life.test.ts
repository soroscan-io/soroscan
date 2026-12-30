import { expect, test } from "vitest";
import {
  ContractIdPreimage,
  ContractIdPreimageFromAddress,
  CreateContractArgs,
  CreateContractArgsV2,
  LedgerEntry,
  LedgerEntryChange,
  LedgerEntryData,
  LedgerEntryExt,
  OperationMeta,
  SorobanAuthorizationEntry,
  SorobanAuthorizedFunction,
  SorobanAuthorizedInvocation,
  TransactionEnvelope,
  TransactionMeta,
  type ContractExecutable,
} from "@stellar/stellar-sdk/xdr";
import { innerTransaction, type AppliedTransaction } from "./applied";
import { closes, onlyTransactionOf } from "./closes.fixture";
import { lifeIn } from "./contract-life";
import { openLedger } from "./ledger";
import {
  accountAddress,
  builtIn,
  contractAddress,
  instance,
  lentBy,
  ownCode,
} from "@/lib/ledger-entry.fixture";

const MAKER = "GDMFUM2HJYX5VFUYUVNQ7JDP7IEGGBXK3RKO7NYSBNRUN5UQSUS66RLQ";

test.each([
  {
    contract: "CCB3GJQG3PLAEJ6M2C5DKSPDWXTN47WSSWVPR4FEEFFCZTDEPA24VB7Y",
    maker: "GA3QCDYSE67O6WL6EP5O6MGXQOXBD7E2GNIWNKMJKTBRIXNHIKR2NBVQ",
    ledger: 65713487,
    closedAt: "2026-11-28T08:11:55Z",
    txHash: "9091b421ce74d8e6f621d15babc39355364214ebf060dc635a36b953f235091b",
    code: "34c83ca4bc8bb6c0b37acd483ae23fb6a6087d1c32c19cbe580980bbc44d0d9d",
    until: 67787086,
  },
  {
    contract: "CDYPBBLMABK4U5IR7JUOIRZQJ5DIEFXDXHFOEHRDPCD2LKRN5U2VX5Y3",
    maker: MAKER,
    ledger: 65811709,
    closedAt: "2026-12-04T00:37:51Z",
    txHash: "7a99ef5c10bd523633ce20d64639c91d70e0b793255e0c2a59ba302a3b9288e1",
    code: "7ab60acb8c35c47c5d5b20278dfd20cf7b1afe665d9ebde2b300f739542d6d03",
    until: 67885308,
  },
])(
  "a ledger tells who made a contract in it: $ledger",
  ({ contract, maker, ...event }) => {
    expect(openLedger(closes, event.ledger).lifeOf(contract)).toEqual({
      events: [{ what: "created", ...event, source: maker, deployer: maker }],
    });
  },
);

const CONTRACT = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const OTHER = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";

const CREATION = onlyTransactionOf(65811709);
const CALL = onlyTransactionOf(66181377);
const CALLER = "GBBV3KTOZGR63TNKAB4RWNLRVXQ46TNQCSFKDS755W4YTBVPPN5ZWTZB";
const CALLED = {
  called: "CDL74RF5BLYR2YBLCCI7F5FB6TPSCLKEJUBSD2RSVWZ4YHF3VMFAIGWA",
  functionName: "plant",
};

const codeWith = (byte: number) => ownCode(new Uint8Array(32).fill(byte));

/** A contract as it is in the ledger, which wrote it last in this one. */
function entryOf(contract: string, runs: ContractExecutable, writtenIn = 900) {
  return new LedgerEntry({
    lastModifiedLedgerSeq: writtenIn,
    data: LedgerEntryData.fromXdr(instance(contract, runs), "base64"),
    ext: LedgerEntryExt.v0(),
  });
}

const {
  ledgerEntryState: was,
  ledgerEntryUpdated: became,
  ledgerEntryCreated: began,
  ledgerEntryRestored: returned,
} = LedgerEntryChange;

/** A real transaction, as if it had done this to the ledger. */
function doing(
  transaction: AppliedTransaction,
  ...changes: LedgerEntryChange[]
): AppliedTransaction {
  const meta = TransactionMeta.operations([new OperationMeta({ changes })]);
  return { ...transaction, meta };
}

test("a ledger tells who gave a contract other code", () => {
  const [before, after] = [codeWith(1), codeWith(2)];
  const change = doing(
    CALL,
    was(entryOf(CONTRACT, before)),
    became(entryOf(CONTRACT, after)),
  );

  expect(lifeIn([change], CONTRACT)).toEqual({
    events: [
      {
        what: "changed",
        ledger: 66181377,
        closedAt: CALL.closedAt,
        txHash: CALL.hash,
        source: CALLER,
        ...CALLED,
        code: "02".repeat(32),
      },
    ],
    writtenBefore: 900,
  });
  expect(lifeIn([change], OTHER)).toEqual({ events: [] });
});

test("one that is brought back can get other code on the way", () => {
  const change = doing(
    CALL,
    returned(entryOf(CONTRACT, codeWith(1))),
    became(entryOf(CONTRACT, codeWith(2))),
  );

  expect(lifeIn([change], CONTRACT).events).toMatchObject([
    { what: "changed", code: "02".repeat(32) },
  ]);
});

test("a contract that writes something down keeps its code", () => {
  const runs = codeWith(1);
  const write = (writtenIn: number) =>
    doing(
      CALL,
      was(entryOf(CONTRACT, runs, writtenIn)),
      became(entryOf(CONTRACT, runs, 66181377)),
    );

  expect(lifeIn([write(700), write(66181377)], CONTRACT)).toEqual({
    events: [],
    writtenBefore: 700, // and not what the first of the two left
  });
});

test("the newest comes first", () => {
  const { events, writtenBefore } = lifeIn(
    [
      doing(CREATION, began(entryOf(CONTRACT, codeWith(1)))),
      doing(
        CALL,
        was(entryOf(CONTRACT, codeWith(1))),
        became(entryOf(CONTRACT, codeWith(2))),
      ),
    ],
    CONTRACT,
  );

  expect(events.map(({ what }) => what)).toEqual(["changed", "created"]);
  expect(writtenBefore).toBe(900);
});

test.each([
  { by: "a call", transaction: CALL },
  { by: "the making of another", transaction: CREATION },
])("one that came with $by has nobody who agreed to it", ({ transaction }) => {
  const made = doing(transaction, began(entryOf(CONTRACT, codeWith(1))));
  const [event] = lifeIn([made], CONTRACT).events;

  expect(event.what).toBe("created");
  expect(event.deployer).toBeUndefined();
});

// a real contract, and what its address was made from
const MADE = "CDYPBBLMABK4U5IR7JUOIRZQJ5DIEFXDXHFOEHRDPCD2LKRN5U2VX5Y3";
const TERMS = {
  contractIdPreimage: ContractIdPreimage.contractIdPreimageFromAddress(
    new ContractIdPreimageFromAddress({
      address: accountAddress(MAKER),
      salt: "abfcd742b168040beef9e5bfa46e993566a91a1c62a7b555ab191df68b57d73f",
    }),
  ),
  executable: codeWith(1),
};
const {
  sorobanAuthorizedFunctionTypeCreateContractHostFn: making,
  sorobanAuthorizedFunctionTypeCreateContractV2HostFn: makingWith,
} = SorobanAuthorizedFunction;

/** A real call, as if this had been signed for it before somebody sent it. */
function sentWith(
  signed: SorobanAuthorizedFunction,
  isNested: boolean,
): AppliedTransaction {
  // not the one that all tests share
  const envelope = TransactionEnvelope.fromXdr(CALL.envelope.toXdr());
  const [{ body }] = innerTransaction(envelope).operations;
  if (body.type !== "invokeHostFunction") {
    throw new Error("nothing is called");
  }
  const { auth } = body.invokeHostFunctionOp;
  const [{ credentials, rootInvocation }] = auth;
  const own = new SorobanAuthorizedInvocation({
    function: signed,
    subInvocations: [],
  });
  auth.push(
    new SorobanAuthorizationEntry({
      credentials,
      rootInvocation: isNested
        ? new SorobanAuthorizedInvocation({
            function: rootInvocation.function,
            subInvocations: [...rootInvocation.subInvocations, own],
          })
        : own,
    }),
  );
  return { ...CALL, envelope };
}

test.each([
  {
    about: "alone",
    signed: making(new CreateContractArgs(TERMS)),
    isNested: false,
  },
  {
    about: "as a part of a call",
    signed: makingWith(
      new CreateContractArgsV2({ ...TERMS, constructorArgs: [] }),
    ),
    isNested: true,
  },
])(
  "whoever signed for a contract is its maker, and not who sent it: $about",
  ({ signed, isNested }) => {
    const made = doing(
      sentWith(signed, isNested),
      began(entryOf(MADE, codeWith(1))),
      began(entryOf(CONTRACT, codeWith(1))),
    );
    const [event] = lifeIn([made], MADE).events;
    const [other] = lifeIn([made], CONTRACT).events;

    expect(event).toMatchObject({
      what: "created",
      source: CALLER,
      deployer: MAKER,
      ...CALLED,
    });
    // the signature says nothing about what else came of it
    expect(other).toMatchObject({ what: "created", source: CALLER });
    expect(other.deployer).toBeUndefined();
  },
);

test.each([
  { of: "the network", runs: builtIn(), code: "token" },
  {
    of: "another contract",
    runs: lentBy(contractAddress(OTHER), "v1"),
    code: `${OTHER}:v1`,
  },
])("the code of $of has a name of its own", ({ runs, code }) => {
  const made = doing(CREATION, began(entryOf(CONTRACT, runs)));

  expect(lifeIn([made], CONTRACT).events).toMatchObject([
    { what: "created", source: MAKER, code },
  ]);
});
