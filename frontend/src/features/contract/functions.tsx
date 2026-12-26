import type { UseQueryResult } from "@tanstack/react-query";
import { PartNotLoaded } from "@/components/explanation";
import { Message, Panel } from "@/components/panel";
import { UntrustedText } from "@/components/untrusted-text";
import { ValueBar } from "@/features/entity-shell";
import type {
  ContractErrorCase,
  ContractErrorEnum,
  ContractExecutable,
  ContractFunctionSpec,
} from "@/lib/contract";
import type { ContractCodeDetails } from "@/lib/queries";

const LONGEST_DOC = 1024; // what a contract can hold for one of them

/** A function or error's own rustdoc comment, one `///` line per source line. */
function DocLines({ text }: { text: string }) {
  if (text.length === 0) {
    return null;
  }
  return (
    <div className="font-mono text-muted-foreground">
      {text.split("\n").map((line, index) => (
        <div key={index}>
          /// <UntrustedText value={line} maxLength={LONGEST_DOC} />
        </div>
      ))}
    </div>
  );
}

function TypeName({ name }: { name: string }) {
  return (
    <UntrustedText value={name} className="text-sky-800 dark:text-sky-400" />
  );
}

function FunctionSignature({ fn }: { fn: ContractFunctionSpec }) {
  return (
    <span className="font-mono">
      <span className="text-sky-800 dark:text-sky-400">fn</span>{" "}
      <span className="text-foreground">
        <UntrustedText value={fn.name} />
      </span>
      <span className="text-muted-foreground">(</span>
      <wbr />
      {fn.inputs.map((arg, index) => (
        <span key={arg.name}>
          {index > 0 ? <span className="text-muted-foreground">, </span> : null}
          <UntrustedText value={arg.name} />
          <span className="text-muted-foreground">: </span>
          <TypeName name={arg.type} />
        </span>
      ))}
      <span className="text-muted-foreground">)</span>
      {fn.outputs.length === 0 ? null : (
        <>
          <span className="text-muted-foreground"> -&gt; </span>
          {fn.outputs.map((type, index) => (
            <span key={index}>
              {index > 0 ? (
                <span className="text-muted-foreground">, </span>
              ) : null}
              <TypeName name={type} />
            </span>
          ))}
        </>
      )}
    </span>
  );
}

function FunctionEntry({ fn }: { fn: ContractFunctionSpec }) {
  return (
    <div className="flex flex-col gap-1">
      <DocLines text={fn.doc} />
      <FunctionSignature fn={fn} />
    </div>
  );
}

function ErrorCaseLine({ errorCase }: { errorCase: ContractErrorCase }) {
  return (
    <div className="flex flex-col gap-1 ps-4">
      <DocLines text={errorCase.doc} />
      <span className="font-mono">
        <UntrustedText value={errorCase.name} />
        <span className="text-muted-foreground">{` = ${errorCase.value},`}</span>
      </span>
    </div>
  );
}

function ErrorEnumBlock({ error }: { error: ContractErrorEnum }) {
  return (
    <div className="flex flex-col gap-1">
      <DocLines text={error.doc} />
      <p className="font-mono text-muted-foreground">#[contracterror]</p>
      <p className="font-mono">
        <span className="text-sky-800 dark:text-sky-400">enum</span>{" "}
        <UntrustedText value={error.name} />
        <span className="text-muted-foreground"> {"{"}</span>
      </p>
      <div className="flex flex-col gap-3">
        {error.cases.map((errorCase) => (
          <ErrorCaseLine key={errorCase.name} errorCase={errorCase} />
        ))}
      </div>
      <p className="font-mono text-muted-foreground">{"}"}</p>
    </div>
  );
}

export function ListSkeleton({ title }: { title: string }) {
  return (
    <Panel title={title}>
      <ul className="flex flex-col gap-2">
        {[0, 1, 2].map((index) => (
          <li key={index}>
            <ValueBar className="w-full max-w-[24rem]" />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** What others can ask a contract to do, and the errors it can answer with. */
export function Functions({
  executable,
  code,
}: {
  executable: ContractExecutable;
  code: UseQueryResult<ContractCodeDetails>;
}) {
  if (executable.kind === "stellarAsset") {
    return (
      <Message>
        It has no code of its own: this is the contract the network gives every
        token. All of them have the same functions, such as transfer, balance
        and approve, which the SEP-41 standard describes.
      </Message>
    );
  }
  if (code.isPending) {
    return <ListSkeleton title="Functions" />;
  }
  if (code.isError) {
    return <PartNotLoaded what="the code of this contract" query={code} />;
  }
  if (code.data.interface === undefined) {
    return (
      <Message>
        The code of this contract does not say which functions it has.
      </Message>
    );
  }
  const { functions, errors } = code.data.interface;
  return (
    <>
      <Panel
        title="Functions"
        hint="What others can ask this contract to do. The words above a function are from its author."
      >
        <ol className="divide-y divide-border/60">
          {functions.map((fn) => (
            <li key={fn.name} className="py-3 first:pt-0">
              <FunctionEntry fn={fn} />
            </li>
          ))}
        </ol>
      </Panel>
      {errors.length === 0 ? null : (
        <Panel
          title="Errors"
          hint="What it can answer when it refuses to do something."
        >
          <ol className="flex flex-col gap-5">
            {errors.map((error) => (
              <li key={error.name}>
                <ErrorEnumBlock error={error} />
              </li>
            ))}
          </ol>
        </Panel>
      )}
    </>
  );
}
