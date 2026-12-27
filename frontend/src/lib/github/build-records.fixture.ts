// What GitHub answers about the code of contracts on mainnet, with the parts
// that are read and nothing else.
function recordOf(payload: string, sig: string, rawBytes: string) {
  return {
    bundle: {
      dsseEnvelope: {
        payload,
        payloadType: "application/vnd.in-toto+json",
        signatures: [{ sig }],
      },
      verificationMaterial: { certificate: { rawBytes } },
    },
  };
}

// a pool that was built by the steps that most authors use
export const repository = "blend-capital/blend-contracts-v2";
export const hash =
  "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e";
export const commit = "c19abee5b9be4f49e0cda9057e87d343e5dcc095";

export const build = recordOf(
  "eyJfdHlwZSI6Imh0dHBzOi8vaW4tdG90by5pby9TdGF0ZW1lbnQvdjEiLCJzdWJqZWN0Ijpbey" +
    "JuYW1lIjoicG9vbF92Mi4wLjAud2FzbSIsImRpZ2VzdCI6eyJzaGEyNTYiOiJhNDFmYzUzZDY3" +
    "NTNiNmMwNGViMTViMDIxYzU1MDUyMzY2YTRjOGUwZTIxYmM3MjcwMGY0NjEyNjRlYzEzNTBlIn" +
    "19XSwicHJlZGljYXRlVHlwZSI6Imh0dHBzOi8vc2xzYS5kZXYvcHJvdmVuYW5jZS92MSIsInBy" +
    "ZWRpY2F0ZSI6eyJidWlsZERlZmluaXRpb24iOnsiYnVpbGRUeXBlIjoiaHR0cHM6Ly9hY3Rpb2" +
    "5zLmdpdGh1Yi5pby9idWlsZHR5cGVzL3dvcmtmbG93L3YxIiwiZXh0ZXJuYWxQYXJhbWV0ZXJz" +
    "Ijp7IndvcmtmbG93Ijp7InJlZiI6InJlZnMvdGFncy92Mi4wLjAiLCJyZXBvc2l0b3J5IjoiaH" +
    "R0cHM6Ly9naXRodWIuY29tL2JsZW5kLWNhcGl0YWwvYmxlbmQtY29udHJhY3RzLXYyIiwicGF0" +
    "aCI6Ii5naXRodWIvd29ya2Zsb3dzL3JlbGVhc2UueW1sIn19LCJpbnRlcm5hbFBhcmFtZXRlcn" +
    "MiOnsiZ2l0aHViIjp7ImV2ZW50X25hbWUiOiJwdXNoIiwicmVwb3NpdG9yeV9pZCI6Ijg5NzM2" +
    "NDMzMiIsInJlcG9zaXRvcnlfb3duZXJfaWQiOiIxMTMzNTc3MjAiLCJydW5uZXJfZW52aXJvbm" +
    "1lbnQiOiJnaXRodWItaG9zdGVkIn19LCJyZXNvbHZlZERlcGVuZGVuY2llcyI6W3sidXJpIjoi" +
    "Z2l0K2h0dHBzOi8vZ2l0aHViLmNvbS9ibGVuZC1jYXBpdGFsL2JsZW5kLWNvbnRyYWN0cy12Mk" +
    "ByZWZzL3RhZ3MvdjIuMC4wIiwiZGlnZXN0Ijp7ImdpdENvbW1pdCI6ImMxOWFiZWU1YjliZTRm" +
    "NDllMGNkYTkwNTdlODdkMzQzZTVkY2MwOTUifX1dfSwicnVuRGV0YWlscyI6eyJidWlsZGVyIj" +
    "p7ImlkIjoiaHR0cHM6Ly9naXRodWIuY29tL3N0ZWxsYXItZXhwZXJ0L3Nvcm9iYW4tYnVpbGQt" +
    "d29ya2Zsb3cvLmdpdGh1Yi93b3JrZmxvd3MvcmVsZWFzZS55bWxAcmVmcy9oZWFkcy9tYWluIn" +
    "0sIm1ldGFkYXRhIjp7Imludm9jYXRpb25JZCI6Imh0dHBzOi8vZ2l0aHViLmNvbS9ibGVuZC1j" +
    "YXBpdGFsL2JsZW5kLWNvbnRyYWN0cy12Mi9hY3Rpb25zL3J1bnMvMTQ0NTAzMjU2MzUvYXR0ZW" +
    "1wdHMvMSJ9fX19",
  "MEQCIAyhIUOHkvyshxxX8SkJ1KDzKzY8DaojrgZeAKfaytVbAiB4LYYvSIWH4wtRpup/1GfFog" +
    "31GFMK17jPm3Q71duhRg==",
  "MIIHJTCCBqugAwIBAgIUc0sJCYaKoCpD83E0pG7J43ZvF5swCgYIKoZIzj0EAwMwNzEVMBMGA1" +
    "UEChMMc2lnc3RvcmUuZGV2MR4wHAYDVQQDExVzaWdzdG9yZS1pbnRlcm1lZGlhdGUwHhcNMjUw" +
    "NDE0MTYwNzE1WhcNMjUwNDE0MTYxNzE1WjAAMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2t" +
    "fZRK9DaoPgIU+b0gHVn2Wny2OXLU0p3y4h4SVbaltSXdLKFf6L5c3I1lUJAUq5cd4fqH8yUhgo" +
    "0MJbHW8pJqOCBcowggXGMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEFBQcDAzAdBg" +
    "NVHQ4EFgQU5E64oBYuIutOqCRjBrk9/Ri8PBYwHwYDVR0jBBgwFoAU39Ppz1YkEZb5qNjpKFWi" +
    "xi4YZD8wdAYDVR0RAQH/BGowaIZmaHR0cHM6Ly9naXRodWIuY29tL3N0ZWxsYXItZXhwZXJ0L3" +
    "Nvcm9iYW4tYnVpbGQtd29ya2Zsb3cvLmdpdGh1Yi93b3JrZmxvd3MvcmVsZWFzZS55bWxAcmVm" +
    "cy9oZWFkcy9tYWluMDkGCisGAQQBg78wAQEEK2h0dHBzOi8vdG9rZW4uYWN0aW9ucy5naXRodW" +
    "J1c2VyY29udGVudC5jb20wEgYKKwYBBAGDvzABAgQEcHVzaDA2BgorBgEEAYO/MAEDBChjMTlh" +
    "YmVlNWI5YmU0ZjQ5ZTBjZGE5MDU3ZTg3ZDM0M2U1ZGNjMDk1MCkGCisGAQQBg78wAQQEG1N0ZW" +
    "xsYXIgRXhwZXJ0IFdBU00gUmVsZWFzZTAuBgorBgEEAYO/MAEFBCBibGVuZC1jYXBpdGFsL2Js" +
    "ZW5kLWNvbnRyYWN0cy12MjAeBgorBgEEAYO/MAEGBBByZWZzL3RhZ3MvdjIuMC4wMDsGCisGAQ" +
    "QBg78wAQgELQwraHR0cHM6Ly90b2tlbi5hY3Rpb25zLmdpdGh1YnVzZXJjb250ZW50LmNvbTB2" +
    "BgorBgEEAYO/MAEJBGgMZmh0dHBzOi8vZ2l0aHViLmNvbS9zdGVsbGFyLWV4cGVydC9zb3JvYm" +
    "FuLWJ1aWxkLXdvcmtmbG93Ly5naXRodWIvd29ya2Zsb3dzL3JlbGVhc2UueW1sQHJlZnMvaGVh" +
    "ZHMvbWFpbjA4BgorBgEEAYO/MAEKBCoMKGZiZDBlMmM1YmJjYmNkMjI0MzljMDZiNWYxZGE0N2" +
    "UyYjI3NjcyZDQwHQYKKwYBBAGDvzABCwQPDA1naXRodWItaG9zdGVkMEMGCisGAQQBg78wAQwE" +
    "NQwzaHR0cHM6Ly9naXRodWIuY29tL2JsZW5kLWNhcGl0YWwvYmxlbmQtY29udHJhY3RzLXYyMD" +
    "gGCisGAQQBg78wAQ0EKgwoYzE5YWJlZTViOWJlNGY0OWUwY2RhOTA1N2U4N2QzNDNlNWRjYzA5" +
    "NTAgBgorBgEEAYO/MAEOBBIMEHJlZnMvdGFncy92Mi4wLjAwGQYKKwYBBAGDvzABDwQLDAk4OT" +
    "czNjQzMzIwMAYKKwYBBAGDvzABEAQiDCBodHRwczovL2dpdGh1Yi5jb20vYmxlbmQtY2FwaXRh" +
    "bDAZBgorBgEEAYO/MAERBAsMCTExMzM1NzcyMDByBgorBgEEAYO/MAESBGQMYmh0dHBzOi8vZ2" +
    "l0aHViLmNvbS9ibGVuZC1jYXBpdGFsL2JsZW5kLWNvbnRyYWN0cy12Mi8uZ2l0aHViL3dvcmtm" +
    "bG93cy9yZWxlYXNlLnltbEByZWZzL3RhZ3MvdjIuMC4wMDgGCisGAQQBg78wARMEKgwoYzE5YW" +
    "JlZTViOWJlNGY0OWUwY2RhOTA1N2U4N2QzNDNlNWRjYzA5NTAUBgorBgEEAYO/MAEUBAYMBHB1" +
    "c2gwZwYKKwYBBAGDvzABFQRZDFdodHRwczovL2dpdGh1Yi5jb20vYmxlbmQtY2FwaXRhbC9ibG" +
    "VuZC1jb250cmFjdHMtdjIvYWN0aW9ucy9ydW5zLzE0NDUwMzI1NjM1L2F0dGVtcHRzLzEwFgYK" +
    "KwYBBAGDvzABFgQIDAZwdWJsaWMwgYoGCisGAQQB1nkCBAIEfAR6AHgAdgDdPTBqxscRMmMZHh" +
    "yZZzcCokpeuN48rf+HinKALynujgAAAZY1DgxUAAAEAwBHMEUCIQCx9KzrSYhnNKGwwVtSI2UN" +
    "SK94TWD7JNHG1DOZaFnb3gIgVgna0yliUM2fKLS96OZiTkaH7I1ioJDXlB1E3LAbILcwCgYIKo" +
    "ZIzj0EAwMDaAAwZQIwWr2vqqSP6ZBA3yMmHiFXmFo9p95CnLQ/thgDfs6vItgPWjpB4AH6PAeq" +
    "HvY0R26WAjEA5hPZmRHLure2Vpu6Z9oLPWOFejegy1/1IqjOnZBStCDsHP+ywDLRdf5ha4t7mW" +
    "cB",
);

/** A vault whose authors wrote the steps of its build themselves. */
export const ownBuild = {
  repository: "upshift-protocol/stellar-upshift-vault-contracts",
  hash: "3bd05dfa2bf65299d359e86a4672a45900e8c5768d9f056ad8da5ccd779bcd12",
  commit: "6b786b5163f721e1657cf27895132bddc9af88b7",
  steps:
    "https://github.com/upshift-protocol/stellar-upshift-vault-contracts/blob/6b786b5163f721e1657cf27895132bddc9af88b7/.github/workflows/release.yml",
  record: recordOf(
    "eyJfdHlwZSI6Imh0dHBzOi8vaW4tdG90by5pby9TdGF0ZW1lbnQvdjEiLCJzdWJqZWN0Ijpb" +
      "eyJuYW1lIjoiYXVndXN0LXZhdWx0X3YwLjEuMC53YXNtIiwiZGlnZXN0Ijp7InNoYTI1NiI6" +
      "IjNiZDA1ZGZhMmJmNjUyOTlkMzU5ZTg2YTQ2NzJhNDU5MDBlOGM1NzY4ZDlmMDU2YWQ4ZGE1" +
      "Y2NkNzc5YmNkMTIifX1dLCJwcmVkaWNhdGVUeXBlIjoiaHR0cHM6Ly9zbHNhLmRldi9wcm92" +
      "ZW5hbmNlL3YxIiwicHJlZGljYXRlIjp7ImJ1aWxkRGVmaW5pdGlvbiI6eyJidWlsZFR5cGUi" +
      "OiJodHRwczovL2FjdGlvbnMuZ2l0aHViLmlvL2J1aWxkdHlwZXMvd29ya2Zsb3cvdjEiLCJl" +
      "eHRlcm5hbFBhcmFtZXRlcnMiOnsid29ya2Zsb3ciOnsicmVmIjoicmVmcy90YWdzL3YwLjEu" +
      "MCIsInJlcG9zaXRvcnkiOiJodHRwczovL2dpdGh1Yi5jb20vdXBzaGlmdC1wcm90b2NvbC9z" +
      "dGVsbGFyLXVwc2hpZnQtdmF1bHQtY29udHJhY3RzIiwicGF0aCI6Ii5naXRodWIvd29ya2Zs" +
      "b3dzL3JlbGVhc2UueW1sIn19LCJpbnRlcm5hbFBhcmFtZXRlcnMiOnsiZ2l0aHViIjp7ImV2" +
      "ZW50X25hbWUiOiJwdXNoIiwicmVwb3NpdG9yeV9pZCI6IjEyODUwNzQ1MjgiLCJyZXBvc2l0" +
      "b3J5X293bmVyX2lkIjoiMTg1MDkxNzY0IiwicnVubmVyX2Vudmlyb25tZW50IjoiZ2l0aHVi" +
      "LWhvc3RlZCJ9fSwicmVzb2x2ZWREZXBlbmRlbmNpZXMiOlt7InVyaSI6ImdpdCtodHRwczov" +
      "L2dpdGh1Yi5jb20vdXBzaGlmdC1wcm90b2NvbC9zdGVsbGFyLXVwc2hpZnQtdmF1bHQtY29u" +
      "dHJhY3RzQHJlZnMvdGFncy92MC4xLjAiLCJkaWdlc3QiOnsiZ2l0Q29tbWl0IjoiNmI3ODZi" +
      "NTE2M2Y3MjFlMTY1N2NmMjc4OTUxMzJiZGRjOWFmODhiNyJ9fV19LCJydW5EZXRhaWxzIjp7" +
      "ImJ1aWxkZXIiOnsiaWQiOiJodHRwczovL2dpdGh1Yi5jb20vdXBzaGlmdC1wcm90b2NvbC9z" +
      "dGVsbGFyLXVwc2hpZnQtdmF1bHQtY29udHJhY3RzLy5naXRodWIvd29ya2Zsb3dzL3JlbGVh" +
      "c2UueW1sQHJlZnMvdGFncy92MC4xLjAifSwibWV0YWRhdGEiOnsiaW52b2NhdGlvbklkIjoi" +
      "aHR0cHM6Ly9naXRodWIuY29tL3Vwc2hpZnQtcHJvdG9jb2wvc3RlbGxhci11cHNoaWZ0LXZh" +
      "dWx0LWNvbnRyYWN0cy9hY3Rpb25zL3J1bnMvMjg1MjExOTYxNzgvYXR0ZW1wdHMvMSJ9fX19",
    "MEQCIBkX8sIXHQHvf+EXK6u2DCKChShFd2RpgEmLRZ2c2KztAiA0elwwGZYvtRc1dAIh7Dxi" +
      "/honwd0xAzYJddbuR2ZlDA==",
    "MIIH7TCCB3OgAwIBAgIUEjQ13zmu86zNROOpvMK9cbQIyPIwCgYIKoZIzj0EAwMwNzEVMBMG" +
      "A1UEChMMc2lnc3RvcmUuZGV2MR4wHAYDVQQDExVzaWdzdG9yZS1pbnRlcm1lZGlhdGUwHhcN" +
      "MjYwNzAxMTQxOTMzWhcNMjYwNzAxMTQyOTMzWjAAMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcD" +
      "QgAE68g/lVt1Jw00G09M0ZDAYvqIViw3q8/uynHHPELrHVETlB/8BLwWkxOW3UtfNEZcZo72" +
      "WUc5BYja2FbBjrqSsaOCBpIwggaOMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEF" +
      "BQcDAzAdBgNVHQ4EFgQU0mbvtoIHXdMLZFI/tEKAqtcNvokwHwYDVR0jBBgwFoAU39Ppz1Yk" +
      "EZb5qNjpKFWixi4YZD8wgYAGA1UdEQEB/wR2MHSGcmh0dHBzOi8vZ2l0aHViLmNvbS91cHNo" +
      "aWZ0LXByb3RvY29sL3N0ZWxsYXItdXBzaGlmdC12YXVsdC1jb250cmFjdHMvLmdpdGh1Yi93" +
      "b3JrZmxvd3MvcmVsZWFzZS55bWxAcmVmcy90YWdzL3YwLjEuMDA5BgorBgEEAYO/MAEBBCto" +
      "dHRwczovL3Rva2VuLmFjdGlvbnMuZ2l0aHVidXNlcmNvbnRlbnQuY29tMBIGCisGAQQBg78w" +
      "AQIEBHB1c2gwNgYKKwYBBAGDvzABAwQoNmI3ODZiNTE2M2Y3MjFlMTY1N2NmMjc4OTUxMzJi" +
      "ZGRjOWFmODhiNzAeBgorBgEEAYO/MAEEBBBSZWxlYXNlICYgQXR0ZXN0MD4GCisGAQQBg78w" +
      "AQUEMHVwc2hpZnQtcHJvdG9jb2wvc3RlbGxhci11cHNoaWZ0LXZhdWx0LWNvbnRyYWN0czAe" +
      "BgorBgEEAYO/MAEGBBByZWZzL3RhZ3MvdjAuMS4wMDsGCisGAQQBg78wAQgELQwraHR0cHM6" +
      "Ly90b2tlbi5hY3Rpb25zLmdpdGh1YnVzZXJjb250ZW50LmNvbTCBggYKKwYBBAGDvzABCQR0" +
      "DHJodHRwczovL2dpdGh1Yi5jb20vdXBzaGlmdC1wcm90b2NvbC9zdGVsbGFyLXVwc2hpZnQt" +
      "dmF1bHQtY29udHJhY3RzLy5naXRodWIvd29ya2Zsb3dzL3JlbGVhc2UueW1sQHJlZnMvdGFn" +
      "cy92MC4xLjAwOAYKKwYBBAGDvzABCgQqDCg2Yjc4NmI1MTYzZjcyMWUxNjU3Y2YyNzg5NTEz" +
      "MmJkZGM5YWY4OGI3MB0GCisGAQQBg78wAQsEDwwNZ2l0aHViLWhvc3RlZDBTBgorBgEEAYO/" +
      "MAEMBEUMQ2h0dHBzOi8vZ2l0aHViLmNvbS91cHNoaWZ0LXByb3RvY29sL3N0ZWxsYXItdXBz" +
      "aGlmdC12YXVsdC1jb250cmFjdHMwOAYKKwYBBAGDvzABDQQqDCg2Yjc4NmI1MTYzZjcyMWUx" +
      "NjU3Y2YyNzg5NTEzMmJkZGM5YWY4OGI3MCAGCisGAQQBg78wAQ4EEgwQcmVmcy90YWdzL3Yw" +
      "LjEuMDAaBgorBgEEAYO/MAEPBAwMCjEyODUwNzQ1MjgwMwYKKwYBBAGDvzABEAQlDCNodHRw" +
      "czovL2dpdGh1Yi5jb20vdXBzaGlmdC1wcm90b2NvbDAZBgorBgEEAYO/MAERBAsMCTE4NTA5" +
      "MTc2NDCBggYKKwYBBAGDvzABEgR0DHJodHRwczovL2dpdGh1Yi5jb20vdXBzaGlmdC1wcm90" +
      "b2NvbC9zdGVsbGFyLXVwc2hpZnQtdmF1bHQtY29udHJhY3RzLy5naXRodWIvd29ya2Zsb3dz" +
      "L3JlbGVhc2UueW1sQHJlZnMvdGFncy92MC4xLjAwOAYKKwYBBAGDvzABEwQqDCg2Yjc4NmI1" +
      "MTYzZjcyMWUxNjU3Y2YyNzg5NTEzMmJkZGM5YWY4OGI3MBQGCisGAQQBg78wARQEBgwEcHVz" +
      "aDB3BgorBgEEAYO/MAEVBGkMZ2h0dHBzOi8vZ2l0aHViLmNvbS91cHNoaWZ0LXByb3RvY29s" +
      "L3N0ZWxsYXItdXBzaGlmdC12YXVsdC1jb250cmFjdHMvYWN0aW9ucy9ydW5zLzI4NTIxMTk2" +
      "MTc4L2F0dGVtcHRzLzEwFgYKKwYBBAGDvzABFgQIDAZwdWJsaWMwFwYKKwYBBAGDvzABFwQJ" +
      "DAdyZWxlYXNlMFkGCisGAQQBg78wARgESwxJcmVwbzp1cHNoaWZ0LXByb3RvY29sL3N0ZWxs" +
      "YXItdXBzaGlmdC12YXVsdC1jb250cmFjdHM6ZW52aXJvbm1lbnQ6cmVsZWFzZTCBigYKKwYB" +
      "BAHWeQIEAgR8BHoAeAB2AN09MGrGxxEyYxkeHJlnNwKiSl643jyt/4eKcoAvKe6OAAABnx4M" +
      "pmAAAAQDAEcwRQIgI1OBi5ZF/Foj/n6k9whe6mTPfvxMfImb9F954V1XGugCIQD40X+9vGRJ" +
      "b3lPpDKNwfthdzBlBbnipZAX0G99ZRf/0DAKBggqhkjOPQQDAwNoADBlAjBLubh8+q/8SBIO" +
      "H+JUoatugDdnAPIBS/qmCbtr1NpAI4xmaRRlqXKC5X0s5BrFzQUCMQDCTY5QHEzNuor+NSYT" +
      "CX9him1hL7EFDyAYyakCAxfuTZUXoau2A752LQihqPHPspE=",
  ),
};

/** What GitHub says about the release of that vault, which proves no build. */
export const release = recordOf(
  "eyJfdHlwZSI6Imh0dHBzOi8vaW4tdG90by5pby9TdGF0ZW1lbnQvdjEiLCJzdWJqZWN0Ijpbey" +
    "J1cmkiOiJwa2c6Z2l0aHViL3Vwc2hpZnQtcHJvdG9jb2wvc3RlbGxhci11cHNoaWZ0LXZhdWx0" +
    "LWNvbnRyYWN0c0B2MC4xLjAiLCJkaWdlc3QiOnsic2hhMSI6IjZiNzg2YjUxNjNmNzIxZTE2NT" +
    "djZjI3ODk1MTMyYmRkYzlhZjg4YjcifX0seyJuYW1lIjoiYXVndXN0LXZhdWx0X3YwLjEuMC53" +
    "YXNtIiwiZGlnZXN0Ijp7InNoYTI1NiI6IjNiZDA1ZGZhMmJmNjUyOTlkMzU5ZTg2YTQ2NzJhND" +
    "U5MDBlOGM1NzY4ZDlmMDU2YWQ4ZGE1Y2NkNzc5YmNkMTIifX0seyJuYW1lIjoieGxtLXN0cmF0" +
    "ZWd5X3YwLjEuMC53YXNtIiwiZGlnZXN0Ijp7InNoYTI1NiI6ImUzNDQzZTM3YjZkYTc2ZWYwNj" +
    "EwNTFmNWUxNzA1MzdlZjZlNTk2NzExODY5YzA5YTFlYzljZDllNTUzNDVkYTQifX1dLCJwcmVk" +
    "aWNhdGVUeXBlIjoiaHR0cHM6Ly9pbi10b3RvLmlvL2F0dGVzdGF0aW9uL3JlbGVhc2UvdjAuMi" +
    "IsInByZWRpY2F0ZSI6eyJkYXRhYmFzZUlkIjoiMzQ3NTEwNzc0Iiwib3duZXJJZCI6IjE4NTA5" +
    "MTc2NCIsInBhY2thZ2VJZCI6IjEyODUwNzQ1MjgiLCJwdXJsIjoicGtnOmdpdGh1Yi91cHNoaW" +
    "Z0LXByb3RvY29sL3N0ZWxsYXItdXBzaGlmdC12YXVsdC1jb250cmFjdHNAdjAuMS4wIiwicmVw" +
    "b3NpdG9yeSI6InVwc2hpZnQtcHJvdG9jb2wvc3RlbGxhci11cHNoaWZ0LXZhdWx0LWNvbnRyYW" +
    "N0cyIsInJlcG9zaXRvcnlJZCI6IjEyODUwNzQ1MjgiLCJ0YWciOiJ2MC4xLjAifX0=",
  "MEQCIBgJmBfecIz20ZRcqS4BYusTwJVYNvPoVTE4knlV85ejAiAcVVFqEiXk4zQAb/7ACat6ot" +
    "EFfUUWosJxtB5r1Nr/DA==",
  "MIICKzCCAbCgAwIBAgIUFEsbikF1pCGydxjUbs+jmoS800MwCgYIKoZIzj0EAwMwODEVMBMGA1" +
    "UEChMMR2l0SHViLCBJbmMuMR8wHQYDVQQDExZGdWxjaW8gSW50ZXJtZWRpYXRlIGwxMB4XDTI2" +
    "MDYxMjAwMDAwMFoXDTI3MDYxMjAwMDAwMFowKjEVMBMGA1UEChMMR2l0SHViLCBJbmMuMREwDw" +
    "YDVQQDEwhBdHRlc3RlcjBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABGUVEVNqcSQmA0J45gqV" +
    "HzCQkSWaZn4DucVDFhO4Q5OWgVdOP4WF44OUvFXQm9lDfRrHMsIVHEbvMfL7SHOVuVWjgaUwga" +
    "IwDgYDVR0PAQH/BAQDAgeAMBMGA1UdJQQMMAoGCCsGAQUFBwMDMAwGA1UdEwEB/wQCMAAwHQYD" +
    "VR0OBBYEFDrgKNmcXl2HuRedxYt9HulXf/9IMB8GA1UdIwQYMBaAFMDhuFKkS08+3no4EQbPSY" +
    "6hRZszMC0GA1UdEQQmMCSGImh0dHBzOi8vZG90Y29tLnJlbGVhc2VzLmdpdGh1Yi5jb20wCgYI" +
    "KoZIzj0EAwMDaQAwZgIxAJnC2khPGWJqZiEFvgyv0rktYBinUh6AkDn43wYSgUhzm8aRUa+rF2" +
    "5Qk1ZeoGi3IAIxAIgIBMwOkMqDQ1DVCJydaIZu1bxtvgX9Anva7kRDZrboNxsAllbdnorYRTm9" +
    "mxkZaQ==",
);
