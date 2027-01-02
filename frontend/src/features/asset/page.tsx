import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Address } from "@/components/address";
import { Owner, WarningNotice } from "@/components/address-label";
import { AssetLogo } from "@/components/asset-icon";
import { NotLoaded } from "@/components/explanation";
import { Columns } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { Website, WebsiteNotice } from "@/components/website";
import { AboutToken, AboutXlm } from "@/features/asset/about";
import { Price } from "@/features/asset/price";
import { TokensNamed } from "@/features/asset/same-name";
import { Spread } from "@/features/asset/spread";
import { TokenStats, XlmStats } from "@/features/asset/stats";
import { TokenCheck } from "@/features/asset/token-check";
import { Trades } from "@/features/asset/trades";
import { useReportedWebsite } from "@/features/asset/use-reported-website";
import { EntityShell, Facts } from "@/features/entity-shell";
import { InvalidEntity } from "@/features/invalid-entity";
import { Missing } from "@/features/missing";
import { questionsAbout } from "@/lib/ai/questions";
import { assetName, useAssetMeta } from "@/lib/asset-meta";
import { NotFoundError, type AssetRef } from "@/lib/horizon/client";
import { markOf, useLabels, warningOf } from "@/lib/labels";
import { XLM } from "@/lib/market";
import { hasMarket } from "@/lib/market-queries";
import { ACTIVE_NETWORK, appPath } from "@/lib/network";
import { tokenText } from "@/lib/page-texts";
import { assetStatQuery } from "@/lib/queries";
import { classifySearch, readId } from "@/lib/search";
import { useSeo } from "@/lib/seo";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

/** The frame for both kinds: what it is called, whose it is, and its issuer. */
function AssetShell({
  asset: { code, issuer },
  hasWarning = false,
  notice,
  questions,
  stats,
  children,
}: {
  asset: AssetRef;
  hasWarning?: boolean;
  notice?: ReactNode;
  questions?: string[];
  stats?: ReactNode;
  children?: ReactNode;
}) {
  const meta = useAssetMeta(code, issuer);
  const name = assetName(code, meta);
  // for the whole address on one line
  const hasRoom = useMediaQuery("print, (min-width: 48rem)");
  return (
    <EntityShell
      title={code}
      picture={(size) => (
        <span
          className={cn(
            "flex rounded-full",
            hasWarning && "outline-2 outline-offset-2 outline-destructive",
          )}
        >
          <AssetLogo code={code} issuer={issuer} size={size} />
        </span>
      )}
      about={
        <Facts>
          {name === undefined ? null : (
            <UntrustedText value={name} maxLength={64} />
          )}
          {meta === undefined ? null : (
            <Website name={meta.domain} maxLength={40} isLink />
          )}
          {issuer === undefined ? null : <Owner address={issuer} />}
        </Facts>
      }
      identifier={
        issuer === undefined ? (
          <p className="text-pretty text-muted-foreground">
            {meta?.description}
          </p>
        ) : (
          <p className="flex items-baseline gap-1.5 text-muted-foreground">
            Issued by <Address value={issuer} full={hasRoom} />
          </p>
        )
      }
      notice={notice}
      questions={questions}
      stats={stats}
    >
      {children}
    </EntityShell>
  );
}

function XlmPage() {
  useSeo(tokenText(XLM));
  return (
    <AssetShell
      asset={XLM}
      questions={questionsAbout({ kind: "asset", ...XLM, isReported: false })}
      stats={<XlmStats asset={XLM} />}
    >
      {hasMarket(ACTIVE_NETWORK) ? (
        <Columns aside={<AboutXlm />}>
          <Price asset={XLM} />
          <Trades asset={XLM} />
        </Columns>
      ) : (
        <AboutXlm />
      )}
    </AssetShell>
  );
}

function NoHolders({ code, issuer }: Required<AssetRef>) {
  return (
    <Missing
      found={{ type: "asset", value: `${code}-${issuer}` }}
      title="No account holds this token"
      next={
        <Link
          to={appPath(`/asset/${code}`)}
          className="text-link transition-colors hover:text-link-hover"
        >
          Show all tokens named {code}
        </Link>
      }
    >
      <p>
        This issuer has no {code} that anybody agreed to hold, so there are no
        holders, no supply and no trades to show. Compare the first and the last
        characters of the issuer with where you found it.
      </p>
    </Missing>
  );
}

function TokenPage({ asset }: { asset: Required<AssetRef> }) {
  const stat = useQuery(assetStatQuery(ACTIVE_NETWORK, asset));
  const mark = markOf(useLabels(), asset.issuer);
  const website = useReportedWebsite(asset);
  const reported = mark.report ? "issuer" : website && "website";
  const isReported = reported !== undefined;
  const isTraded = hasMarket(ACTIVE_NETWORK);
  const shell = {
    asset,
    hasWarning: isReported || warningOf(mark) !== undefined,
    notice: (
      <>
        <WarningNotice mark={mark} subject="token" />
        {mark.report === undefined && website !== undefined ? (
          <WebsiteNotice website={website} whose="of this token" />
        ) : null}
      </>
    ),
  };
  const questions = questionsAbout({ kind: "asset", ...asset, isReported });
  const isUnheld = stat.error instanceof NotFoundError;
  useSeo({ ...tokenText(asset, mark), noindex: isUnheld });
  if (stat.isError) {
    return (
      <AssetShell {...shell} questions={isUnheld ? undefined : questions}>
        {isUnheld ? (
          <NoHolders {...asset} />
        ) : (
          <NotLoaded what="this token" query={stat} />
        )}
      </AssetShell>
    );
  }
  const check =
    isTraded && stat.isSuccess ? (
      <TokenCheck asset={asset} stat={stat.data} />
    ) : null;
  return (
    <AssetShell
      {...shell}
      questions={questions}
      stats={<TokenStats asset={asset} stat={stat.data} reported={reported} />}
    >
      {stat.isPending ? null : (
        <Columns
          lead={isReported ? null : check}
          aside={<AboutToken asset={asset} stat={stat.data} />}
        >
          {isReported ? check : isTraded ? <Price asset={asset} /> : null}
          <Spread stat={stat.data} />
          {isTraded && !isReported ? <Trades asset={asset} /> : null}
        </Columns>
      )}
    </AssetShell>
  );
}

const NAME = /^[A-Za-z0-9]{1,12}$/;

/** `/asset/XLM`, `/asset/USDC-GA5Z...KZVN`, or only the name of a token. */
export function AssetPage() {
  const { asset: raw = "" } = useParams();
  if (raw === XLM.code) {
    return <XlmPage />;
  }
  if (readId(raw)?.type === "asset") {
    const [code, issuer] = raw.split("-");
    return <TokenPage key={raw} asset={{ code, issuer }} />;
  }
  const isXlm = classifySearch(raw).value === XLM.code;
  return NAME.test(raw) && !isXlm ? (
    <TokensNamed key={raw} code={raw} />
  ) : (
    <InvalidEntity expected="asset" value={raw} />
  );
}
