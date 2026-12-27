import { useQuery } from "@tanstack/react-query";
import {
  Blend,
  Blocks,
  Clock,
  FileCodeCorner,
  LayoutGrid,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import { Address } from "@/components/address";
import { AddressProof } from "@/components/address-label";
import { Panel } from "@/components/panel";
import { ProjectLink } from "@/components/project-link";
import { Row } from "@/features/entity-shell";
import { IssuerRules } from "@/features/issuer-rules";
import { formatMinute } from "@/lib/flow/text";
import type { AssetRef, AssetStatRecord } from "@/lib/horizon/client";
import { labelsQuery, projectOf } from "@/lib/labels";
import { sameCodeQuery } from "@/lib/market-queries";
import { ACTIVE_NETWORK, NETWORKS } from "@/lib/network";
import { accountOpeningQuery, accountQuery } from "@/lib/queries";
import { XLM } from "@/lib/market";

const CONTRACT_HINT =
  "The contract built into the network for this asset, which lets other contracts hold and move it.";

/** Who made a token, and what they can still do to it. */
export function AboutToken({
  asset: { issuer },
  stat,
}: {
  asset: Required<AssetRef>;
  stat: AssetStatRecord;
}) {
  const { data: labels } = useQuery(labelsQuery(ACTIVE_NETWORK));
  const project = labels && projectOf(labels, issuer);
  const account = useQuery(accountQuery(ACTIVE_NETWORK, issuer));
  const { data: opening } = useQuery({
    ...accountOpeningQuery(
      ACTIVE_NETWORK,
      issuer,
      account.data?.sequence ?? "0",
    ),
    enabled: account.isSuccess,
  });
  return (
    <Panel title="About this token">
      <dl>
        <Row
          icon={Wallet}
          label="Issuer"
          hint="The account that made this token. The issuer and the name together are what makes a token unique, because anyone can use any name."
        >
          <div className="flex flex-col items-start gap-1.5">
            <Address value={issuer} />
            <AddressProof address={issuer} />
          </div>
        </Row>
        {project === undefined ? null : (
          <Row
            icon={Blocks}
            label="Project"
            hint="Who is behind this token, with everything else that is theirs."
          >
            <ProjectLink project={project} />
          </Row>
        )}
        <Row
          icon={SlidersHorizontal}
          label="Issuer control"
          hint="Rules the issuer set for everybody who holds the token."
        >
          <IssuerRules flags={stat.flags ?? {}} />
        </Row>
        {opening ? (
          <Row
            icon={Clock}
            label="Issuer opened"
            hint="When the account of the issuer began. A token cannot be older than that."
          >
            {formatMinute(opening.at)}
          </Row>
        ) : null}
        {stat.contract_id === undefined ? null : (
          <Row icon={FileCodeCorner} label="Contract" hint={CONTRACT_HINT}>
            <Address value={stat.contract_id} />
          </Row>
        )}
      </dl>
    </Panel>
  );
}

/** What there is to know about the coin nobody issues. */
export function AboutXlm() {
  const { data: others } = useQuery(sameCodeQuery(ACTIVE_NETWORK, XLM.code));
  return (
    <Panel title="About XLM">
      <dl>
        <Row icon={Wallet} label="Issuer">
          Nobody. It is built into the network, and no more of it is made.
        </Row>
        <Row
          icon={LayoutGrid}
          label="What it is for"
          hint="The network asks for a small fee in XLM for every transaction, and for a deposit in XLM for everything an account keeps."
        >
          Fees and deposits, and as money
        </Row>
        <Row icon={FileCodeCorner} label="Contract" hint={CONTRACT_HINT}>
          <Address value={NETWORKS[ACTIVE_NETWORK].xlmContract} />
        </Row>
        {others === undefined || others.length === 0 ? null : (
          <Row
            icon={Blend}
            label="Same name"
            hint="Any account can make a token and call it XLM. Only the one without an issuer is real."
          >
            {others.length.toLocaleString("en-US")} tokens call themselves XLM
            too. None of them is this one.
          </Row>
        )}
      </dl>
    </Panel>
  );
}
