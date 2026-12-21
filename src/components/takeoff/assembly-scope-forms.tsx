import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ASSEMBLIES,
  type AssemblyConfig,
  type AssemblyId,
  FEEDER_PLACEHOLDER_FT,
  type FeederConfig,
  feederQuantities,
} from "@/lib/estimating/assemblies";

/**
 * Estimator forms for measured coverage (which suppresses only the matching
 * assembly allowance) and individual feeders (75 FT preliminary allowance
 * unless a measured length with evidence is entered). Saved with the policy.
 */
export function AssemblyScopeForms({
  asm,
  setAsm,
  buildings,
}: {
  asm: AssemblyConfig;
  setAsm: (patch: Partial<AssemblyConfig>) => void;
  buildings: string[];
}) {
  const [cov, setCov] = useState({
    assembly: (asm.active[0] ?? ASSEMBLIES[0].id) as AssemblyId,
    building: buildings[0] ?? "",
    scope: "BASE",
    points: "",
    reason: "",
  });
  const [fd, setFd] = useState({
    label: "",
    building: buildings[0] ?? "",
    scope: "BASE",
    source: "normal" as NonNullable<FeederConfig["source"]>,
    measuredFt: "",
    evidence: "",
    sets: "1",
    phases: "3",
    neutrals: "1",
    grounds: "1",
  });
  const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : Number.NaN);
  const covOk =
    cov.building.trim() &&
    cov.scope.trim() &&
    Number.isInteger(int(cov.points)) &&
    cov.reason.trim();
  const measured = fd.measuredFt.trim() ? Number(fd.measuredFt) : null;
  const fdOk =
    fd.label.trim() &&
    fd.building.trim() &&
    (measured === null ||
      (Number.isFinite(measured) && measured > 0 && fd.evidence.trim())) &&
    [fd.sets, fd.phases, fd.neutrals, fd.grounds].every((v) =>
      Number.isInteger(int(v)),
    );

  return (
    <div className="flex flex-col gap-4 rounded-md border p-3">
      <section className="flex flex-col gap-2">
        <h4 className="font-medium">Measured coverage</h4>
        <p className="text-xs text-muted-foreground">
          Points already covered by measured runs. Each entry suppresses only
          the matching assembly allowance in that building and scope.
        </p>
        {asm.coverage.length > 0 && (
          <ul className="text-xs">
            {asm.coverage.map((c, i) => (
              <li
                key={`${c.assembly}-${c.building}-${c.scope}-${c.points}-${c.reason}`}
                className="flex items-center gap-2"
              >
                {c.assembly} · {c.building}/{c.scope} · {c.points} pts —{" "}
                {c.reason}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Remove coverage"
                  onClick={() =>
                    setAsm({
                      coverage: asm.coverage.filter((_, j) => j !== i),
                    })
                  }
                >
                  <IconTrash className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <NativeSelect
            aria-label="Coverage assembly"
            value={cov.assembly}
            onChange={(e) =>
              setCov({ ...cov, assembly: e.target.value as AssemblyId })
            }
          >
            {ASSEMBLIES.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </NativeSelect>
          <Input
            aria-label="Coverage building"
            className="w-24"
            placeholder="Building"
            value={cov.building}
            onChange={(e) => setCov({ ...cov, building: e.target.value })}
          />
          <Input
            aria-label="Coverage scope"
            className="w-20"
            value={cov.scope}
            onChange={(e) => setCov({ ...cov, scope: e.target.value })}
          />
          <Input
            aria-label="Covered points"
            className="w-20"
            placeholder="Points"
            value={cov.points}
            onChange={(e) => setCov({ ...cov, points: e.target.value })}
          />
          <Input
            aria-label="Coverage reason"
            className="w-64"
            placeholder="Which measured run covers it"
            value={cov.reason}
            onChange={(e) => setCov({ ...cov, reason: e.target.value })}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!covOk}
            onClick={() => {
              setAsm({
                coverage: [
                  ...asm.coverage,
                  {
                    assembly: cov.assembly,
                    building: cov.building.trim(),
                    scope: cov.scope.trim(),
                    points: int(cov.points),
                    reason: cov.reason.trim(),
                  },
                ],
              });
              setCov({ ...cov, points: "", reason: "" });
            }}
          >
            <IconPlus className="size-3.5" /> Add coverage
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h4 className="font-medium">Feeders</h4>
        <p className="text-xs text-muted-foreground">
          Each feeder is its own run. Without a measured length and evidence it
          is a {FEEDER_PLACEHOLDER_FT} FT preliminary allowance, never a
          measured fact. Normal and generator feeds to the same ATS stay
          separate.
        </p>
        {asm.feeders.length > 0 && (
          <ul className="text-xs">
            {asm.feeders.map((f, i) => {
              const q = feederQuantities(f);
              return (
                <li
                  key={`${f.building}-${f.id}`}
                  className="flex items-center gap-2"
                >
                  {f.building}/{f.scope ?? "BASE"} · {f.label} ({f.source}) ·{" "}
                  {q.measured
                    ? `measured ${q.lengthFt} FT`
                    : `allowance ${q.lengthFt} FT`}{" "}
                  · phase {q.phaseFt} · neutral {q.neutralFt} · ground{" "}
                  {q.groundFt} · raceway {q.racewayFt} FT
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Remove feeder"
                    onClick={() =>
                      setAsm({
                        feeders: asm.feeders.filter((_, j) => j !== i),
                      })
                    }
                  >
                    <IconTrash className="size-3" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <Input
            aria-label="Feeder name"
            className="w-48"
            placeholder="e.g. MDP to ATS-1"
            value={fd.label}
            onChange={(e) => setFd({ ...fd, label: e.target.value })}
          />
          <Input
            aria-label="Feeder building"
            className="w-24"
            placeholder="Building"
            value={fd.building}
            onChange={(e) => setFd({ ...fd, building: e.target.value })}
          />
          <Input
            aria-label="Feeder scope"
            className="w-20"
            value={fd.scope}
            onChange={(e) => setFd({ ...fd, scope: e.target.value })}
          />
          <NativeSelect
            aria-label="Feeder source"
            value={fd.source}
            onChange={(e) =>
              setFd({
                ...fd,
                source: e.target.value as NonNullable<FeederConfig["source"]>,
              })
            }
          >
            <option value="normal">Normal</option>
            <option value="generator">Generator</option>
            <option value="other">Other</option>
          </NativeSelect>
          <Input
            aria-label="Measured length FT"
            className="w-28"
            placeholder="Measured FT"
            value={fd.measuredFt}
            onChange={(e) => setFd({ ...fd, measuredFt: e.target.value })}
          />
          <Input
            aria-label="Length evidence"
            className="w-48"
            placeholder="Evidence (sheet / scale)"
            value={fd.evidence}
            onChange={(e) => setFd({ ...fd, evidence: e.target.value })}
          />
          {(["sets", "phases", "neutrals", "grounds"] as const).map((k) => (
            <Input
              key={k}
              aria-label={`Feeder ${k}`}
              className="w-16"
              title={k}
              value={fd[k]}
              onChange={(e) => setFd({ ...fd, [k]: e.target.value })}
            />
          ))}
          <Button
            size="sm"
            variant="outline"
            disabled={!fdOk}
            onClick={() => {
              const id = `${fd.label.trim()}-${fd.source}`
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .slice(0, 60);
              setAsm({
                feeders: [
                  ...asm.feeders,
                  {
                    id,
                    label: fd.label.trim(),
                    building: fd.building.trim(),
                    scope: fd.scope.trim() || "BASE",
                    source: fd.source,
                    measuredFt: measured,
                    evidence: measured === null ? null : fd.evidence.trim(),
                    sets: int(fd.sets),
                    phases: int(fd.phases),
                    neutrals: int(fd.neutrals),
                    grounds: int(fd.grounds),
                  },
                ],
              });
              setFd({ ...fd, label: "", measuredFt: "", evidence: "" });
            }}
          >
            <IconPlus className="size-3.5" /> Add feeder
          </Button>
        </div>
      </section>
    </div>
  );
}
