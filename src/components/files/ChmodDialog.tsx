import { useState } from "react";

import { useT } from "@/i18n";

const WHO = ["owner", "group", "other"] as const;
const BITS = [
  { bit: 4, key: "r" },
  { bit: 2, key: "w" },
  { bit: 1, key: "x" },
] as const;

/** Permission editor: checkboxes and an octal field kept in sync. */
export function ChmodDialog({
  name,
  mode,
  onDone,
}: {
  name: string;
  mode: number;
  onDone: (mode: number | null) => void;
}) {
  const t = useT();
  const [m, setM] = useState(mode & 0o777);
  const [octal, setOctal] = useState((mode & 0o777).toString(8).padStart(3, "0"));
  const update = (next: number) => {
    setM(next);
    setOctal(next.toString(8).padStart(3, "0"));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[16vh]"
      onMouseDown={() => onDone(null)}
    >
      <form
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onDone(m);
        }}
        onKeyDown={(e) => e.key === "Escape" && onDone(null)}
        className="animate-pop w-[min(380px,92vw)] rounded-xl border border-line bg-surface p-4 shadow-2xl"
      >
        <h2 className="text-sm font-semibold text-fg">{t("files.chmodTitle", { name })}</h2>
        <table className="mt-3 w-full text-xs">
          <thead className="text-muted">
            <tr>
              <th />
              <th className="font-medium">{t("files.perm.read")}</th>
              <th className="font-medium">{t("files.perm.write")}</th>
              <th className="font-medium">{t("files.perm.exec")}</th>
            </tr>
          </thead>
          <tbody>
            {WHO.map((who, wi) => {
              const shift = (2 - wi) * 3;
              return (
                <tr key={who}>
                  <td className="py-1 text-fg">{t(`files.perm.${who}`)}</td>
                  {BITS.map(({ bit, key }) => {
                    const mask = bit << shift;
                    return (
                      <td key={key} className="text-center">
                        <input
                          type="checkbox"
                          checked={(m & mask) !== 0}
                          onChange={(e) => update(e.target.checked ? m | mask : m & ~mask)}
                          className="accent-[var(--ui-accent)]"
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        <label className="mt-3 flex items-center gap-2 text-xs text-muted">
          {t("files.perm.octal")}
          <input
            value={octal}
            onChange={(e) => {
              setOctal(e.target.value);
              if (/^[0-7]{3}$/.test(e.target.value)) setM(parseInt(e.target.value, 8));
            }}
            className="w-16 rounded-md border border-line bg-bg px-2 py-1 font-mono text-fg outline-none focus:border-accent"
          />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            className="rounded-md px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => onDone(null)}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:opacity-90"
          >
            {t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}
