import { createBrowserRouter, RouterProvider } from "react-router";
import { Crash } from "@/components/crash";
import { Layout } from "@/components/layout";
import { AccountPage } from "@/features/account/page";
import { AssetPage } from "@/features/asset/page";
import { ContractPage } from "@/features/contract/page";
import { ContractsPage } from "@/features/contracts/page";
import { HomePage } from "@/features/home/page";
import { LedgerPage } from "@/features/ledger/page";
import { NotFoundPage } from "@/features/not-found";
import { PostQuantumPage } from "@/features/post-quantum/page";
import { MeantProject, ProjectPage } from "@/features/project/page";
import { ProjectsPage } from "@/features/projects/page";
import { SecretPage } from "@/features/secret";
import { TxPage } from "@/features/tx/page";

const router = createBrowserRouter([
  {
    path: "/",
    element: <Layout />,
    children: [
      {
        errorElement: <Crash />,
        children: [
          { index: true, element: <HomePage /> },
          { path: "tx/:hash", element: <TxPage /> },
          { path: "account/:address", element: <AccountPage /> },
          { path: "asset/:asset", element: <AssetPage /> },
          { path: "contract/:contractId", element: <ContractPage /> },
          { path: "contracts", element: <ContractsPage /> },
          { path: "contracts/post-quantum", element: <PostQuantumPage /> },
          { path: "projects", element: <ProjectsPage /> },
          { path: "projects/:id", element: <MeantProject /> },
          { path: "project", element: <MeantProject /> },
          { path: "project/:id", element: <ProjectPage /> },
          { path: "ledger/:sequence", element: <LedgerPage /> },
          {
            path: "secret-key",
            element: <SecretPage secret="secret key" of="an account" />,
          },
          {
            path: "recovery-phrase",
            element: <SecretPage secret="recovery phrase" of="a wallet" />,
          },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
