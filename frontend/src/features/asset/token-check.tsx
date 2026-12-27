import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronRight,
  CircleHelp,
  Info,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router";
import { Address } from "@/components/address";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { UntrustedText } from "@/components/untrusted-text";
import { useReportedWebsite } from "@/features/asset/use-reported-website";
import { isLocked } from "@/lib/account";
import { assetContract } from "@/lib/asset-contract";
import { assetMetaQuery, assetPath } from "@/lib/asset-meta";
import { chainNow } from "@/lib/clock";
import { adminOf } from "@/lib/contract";
import { count } from "@/lib/flow/text";
import { decimalToStroops, formatAmount } from "@/lib/format";
import {
  NotFoundError,
  type AssetRef,
  type AssetStatRecord,
} from "@/lib/horizon/client";
import {
  labelsQuery,
  markOf,
  NO_LABELS,
  projectOf,
  warningOf,
  type Labels,
} from "@/lib/labels";
import { wellKnownAs } from "@/lib/market";
import {
  ROUND_TRIP,
  roundTripQuery,
  sameCodeQuery,
} from "@/lib/market-queries";
import { ACTIVE_NETWORK } from "@/lib/network";
import {
  accountOpeningQuery,
  accountQuery,
  contractInstanceQuery,
  type ContractInstanceDetails,
} from "@/lib/queries";
import { holdersOf } from "@/lib/same-code";
import {
  judge,
  rivalOf,
  verdictOf,
  type Finding,
  type Level,
  type TokenFacts,
} from "@/lib/token-check";
import { cn } from "@/lib/utils";

/** Nobody but the issuer, where the contract of a token was never made. */
function otherAdmin(
  issuer: string,
  { instance }: ContractInstanceDetails,
  labels: Labels = NO_LABELS,
): TokenFacts["admin"] {
  const address = instance && adminOf(instance);
  if (address === undefined || address === issuer) {
    return null;
  }
  const mark = markOf(labels, address);
  return {
    address,
    isKnown: mark.known !== undefined && warningOf(mark) === undefined,
  };
}

/** Everything the check rests on, once each part is read or has failed. */
function useTokenFacts(
  { code, issuer }: Required<AssetRef>,
  stat: AssetStatRecord,
): TokenFacts | undefined {
  const labels = useQuery(labelsQuery(ACTIVE_NETWORK));
  const account = useQuery(accountQuery(ACTIVE_NETWORK, issuer));
  const opening = useQuery({
    ...accountOpeningQuery(
      ACTIVE_NETWORK,
      issuer,
      account.data?.sequence ?? "0",
    ),
    enabled: account.isSuccess,
  });
  const website = useQuery(assetMetaQuery(ACTIVE_NETWORK, code, issuer));
  const reportedWebsite = useReportedWebsite({ code, issuer });
  const sameCode = useQuery(sameCodeQuery(ACTIVE_NETWORK, code));
  const roundTrip = useQuery(roundTripQuery(ACTIVE_NETWORK, { code, issuer }));
  const isIssuerLocked = account.isSuccess && isLocked(account.data);
  const contract = useQuery({
    ...contractInstanceQuery(
      ACTIVE_NETWORK,
      assetContract(ACTIVE_NETWORK, code, issuer),
    ),
    enabled: isIssuerLocked,
  });

  const isReading =
    [labels, account, website, sameCode, roundTrip].some(
      ({ isPending }) => isPending,
    ) ||
    (account.isSuccess && opening.isPending) ||
    (isIssuerLocked && contract.isPending);
  if (isReading) {
    return undefined;
  }
  const { data: list } = labels;
  const isGone = account.error instanceof NotFoundError;
  const original = wellKnownAs(code);
  return {
    code,
    holders: holdersOf(stat),
    flags: stat.flags ?? {},
    mark: list && markOf(list, issuer),
    issuer: isGone ? null : account.data,
    openedAt: opening.data?.at,
    website: website.data === null ? null : website.data?.domain,
    reportedWebsite: reportedWebsite?.domain,
    rival:
      list && sameCode.data && rivalOf({ code, issuer }, sameCode.data, list),
    namesakes: sameCode.data && sameCode.data.length - 1,
    // an issuer can use both spellings, and then both are its own
    original:
      original?.code === code || original?.issuer === issuer
        ? undefined
        : original,
    admin: contract.data && otherAdmin(issuer, contract.data, list),
    roundTrip:
      roundTrip.data == null
        ? roundTrip.data
        : decimalToStroops(roundTrip.data),
    isBoughtFromIssuer: list && projectOf(list, issuer)?.kind === "rwa",
    now: chainNow(),
  };
}

const MARKS: Record<Level, { icon: LucideIcon; className: string }> = {
  bad: { icon: TriangleAlert, className: "text-destructive" },
  warn: {
    icon: TriangleAlert,
    className: "text-amber-800 dark:text-amber-400",
  },
  unknown: { icon: CircleHelp, className: "text-muted-foreground" },
  note: { icon: Info, className: "text-muted-foreground" },
  ok: { icon: Check, className: "text-emerald-800 dark:text-emerald-400" },
};

const VERDICTS = {
  bad: { icon: ShieldAlert, box: "bg-destructive/10", ink: MARKS.bad },
  warn: { icon: ShieldAlert, box: "bg-amber-500/10", ink: MARKS.warn },
  ok: { icon: ShieldCheck, box: "bg-emerald-500/10", ink: MARKS.ok },
};

function Findings({ findings }: { findings: Finding[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {findings.map(({ id, level, title, text, other, who }) => {
        const { icon: Icon, className } = MARKS[level];
        return (
          <li key={id} className="flex gap-2.5">
            <Icon
              className={cn("mt-0.5 size-4 shrink-0", className)}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="font-medium">{title}</p>
              <p className="text-pretty text-muted-foreground">
                <UntrustedText value={text} maxLength={300} />
                {who === undefined ? null : (
                  <>
                    {" "}
                    <Address value={who} />
                  </>
                )}
                {other === undefined ? null : (
                  <>
                    {" "}
                    <Link
                      to={assetPath(other.code, other.issuer)}
                      className="whitespace-nowrap text-link transition-colors hover:text-link-hover"
                    >
                      Open that one
                    </Link>
                  </>
                )}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** What is left of 100 USDC after buying and selling again, as two bars. */
function RoundTrip({ left }: { left: bigint }) {
  const spent = decimalToStroops(ROUND_TRIP)!;
  const bars = [
    { label: "You pay", amount: spent, className: "bg-muted-foreground/60" },
    { label: "You get back", amount: left, className: "bg-chart" },
  ];
  return (
    <div className="flex flex-col gap-2">
      <p>If you buy for {ROUND_TRIP} USDC and sell at once</p>
      <dl className="flex flex-col gap-2">
        {bars.map(({ label, amount, className }) => (
          <div key={label}>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-mono">
                {formatAmount(String(amount / 100_000n), 2)} USDC
              </dd>
            </div>
            <div
              className="mt-1 h-2 overflow-hidden rounded-full bg-muted"
              aria-hidden="true"
            >
              <div
                className={cn("h-full rounded-full", className)}
                // for the drawing only
                style={{ width: `${Number((amount * 1000n) / spent) / 10}%` }}
              />
            </div>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The findings nobody has to read, behind a line that sums them up. */
function Rest({ findings }: { findings: Finding[] }) {
  const fine = findings.filter(({ level }) => level === "ok").length;
  const others = findings.length - fine;
  const summary = [
    fine > 0 && `${count(fine, "thing")} ${fine === 1 ? "looks" : "look"} fine`,
    others > 0 && `${others} more to know`,
  ].filter(Boolean);
  return findings.length === 0 ? null : (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-muted-foreground transition-colors hover:text-foreground">
        <ChevronRight
          className="size-4 shrink-0 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        {summary.join(", ")}
      </summary>
      <div className="pt-3">
        <Findings findings={findings} />
      </div>
    </details>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <Panel
      title="Token check"
      hint="Facts from the network itself, from the website of the issuer and from the public list of names and reports, turned into plain words."
    >
      <div className="flex flex-col gap-5">{children}</div>
    </Panel>
  );
}

/** What speaks for or against a token, for somebody who thinks of buying it. */
export function TokenCheck({
  asset,
  stat,
}: {
  asset: Required<AssetRef>;
  stat: AssetStatRecord;
}) {
  const facts = useTokenFacts(asset, stat);
  if (facts === undefined) {
    return (
      <Frame>
        <Skeleton className="h-19 w-full rounded-xl" />
        <Skeleton className="h-28 w-full" />
        <span className="sr-only">Checking this token</span>
      </Frame>
    );
  }
  const findings = judge(facts);
  const isSerious = ({ level }: Finding) => level === "bad" || level === "warn";
  const verdict = verdictOf(findings);
  const { icon: Icon, box, ink } = VERDICTS[verdict.level];
  return (
    <Frame>
      <div className={cn("flex gap-3 rounded-xl px-4 py-3", box)}>
        <Icon
          className={cn("mt-0.5 size-5 shrink-0", ink.className)}
          aria-hidden="true"
        />
        <div>
          <p className={cn("font-medium", ink.className)}>{verdict.title}</p>
          <p className="text-pretty">{verdict.text}</p>
        </div>
      </div>
      {findings.some(isSerious) ? (
        <Findings findings={findings.filter(isSerious)} />
      ) : null}
      {facts.roundTrip == null ? null : <RoundTrip left={facts.roundTrip} />}
      <Rest findings={findings.filter((finding) => !isSerious(finding))} />
      <p className="text-pretty text-muted-foreground">
        Prices move all the time, and no check can promise that a token is safe.
      </p>
    </Frame>
  );
}
