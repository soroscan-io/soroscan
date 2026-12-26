import { useEffect } from "react";
import { Navigate } from "react-router";
import { ACTIVE_NETWORK, appPath, networkUrl } from "@/lib/network";
import { searchTargetPath, type Found } from "@/lib/search";

/** Moves on to the right page, which takes the place of the wrong one. */
export function GoTo({ found }: { found: Found }) {
  const { network = ACTIVE_NETWORK } = found;
  const path = searchTargetPath(found);
  useEffect(() => {
    if (network !== ACTIVE_NETWORK) {
      const { hostname } = window.location;
      window.location.replace(
        networkUrl({ hostname, pathname: path, search: "" }, network),
      );
    }
  }, [network, path]);
  return network === ACTIVE_NETWORK ? (
    <Navigate to={appPath(path)} replace />
  ) : null;
}
