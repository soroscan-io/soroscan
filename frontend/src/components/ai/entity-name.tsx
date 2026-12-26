import { Link } from "react-router";
import { Address } from "@/components/address";
import { AssetIcon } from "@/components/asset-icon";
import type { AiRef } from "@/lib/ai/client";
import { assetPath } from "@/lib/asset-meta";
import { kindLabel } from "@/lib/ai/entity";
import { truncateMiddle } from "@/lib/format";
import { appPath } from "@/lib/network";

const LINK = "font-mono text-link transition-colors hover:text-link-hover";

function EntityId({ entity: { kind, id } }: { entity: AiRef }) {
  switch (kind) {
    case "account":
    case "contract":
      return <Address value={id} className="text-xs" />;
    case "tx":
    case "ledger":
      return (
        <Link to={appPath(`/${kind}/${id}`)} title={id} className={LINK}>
          {truncateMiddle(id)}
        </Link>
      );
    case "asset": {
      const [code, issuer] = id.split("-");
      return (
        <span className="inline-flex items-center gap-1.5">
          <AssetIcon code={code} issuer={issuer} size={16} />
          <Link to={assetPath(code, issuer)} className={LINK}>
            {code}
          </Link>
        </span>
      );
    }
  }
}

/** Names what the chat is about, for example "Contract CDL7...IGWA". */
export function AiEntityName({ entity }: { entity: AiRef }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-medium">{kindLabel(entity.kind)}</span>
      <EntityId entity={entity} />
    </span>
  );
}
