import type { useTranslations } from "next-intl"
import { outcomes, priorities, sentiment, stateKeys } from "../lib/labels"

type Translator = ReturnType<typeof useTranslations<"conversationIntelligence">>

const labels = new Map(
  Object.entries({
    ...outcomes,
    ...priorities,
    ...stateKeys,
    ...sentiment,
    new: "newItems",
    verified: "verified",
    resolved: "resolved",
  } as const),
)
const ages = new Map([
  ["<1d", "<1"],
  ["1–<3d", "1–<3"],
  ["3–<7d", "3–<7"],
  ["7d+", "7+"],
])
export function reportLabel(t: Translator, id: string, label: string) {
  if (id === "B3" || id === "B4" || (id === "C6" && label !== "UNKNOWN")) {
    return label
  }
  const days = ages.get(label)
  if (id === "I9" && days) {
    return t("days", { count: days })
  }
  const key = labels.get(label)
  return key ? t(key) : label
}
export function metricValue(
  value: number | null,
  unit: "hours" | "percent" | "count",
  format: (value: number) => string,
  hours: string,
) {
  if (value === null) {
    return "—"
  }
  const formatted = format(value)
  if (unit === "percent") {
    return `${formatted}%`
  }
  if (unit === "hours") {
    return `${formatted} ${hours}`
  }
  return formatted
}

export function reportLabels(
  t: ReturnType<typeof useTranslations<"conversationIntelligence">>,
): Record<string, string> {
  return {
    O1: t("reports.O1"),
    O2: t("reports.O2"),
    O3: t("reports.O3"),
    O4: t("reports.O4"),
    O5: t("reports.O5"),
    O6: t("reports.O6"),
    O7: t("reports.O7"),
    I1: t("reports.I1"),
    I2: t("reports.I2"),
    I3: t("reports.I3"),
    I4: t("reports.I4"),
    I5: t("reports.I5"),
    I6: t("reports.I6"),
    I7: t("reports.I7"),
    I8: t("reports.I8"),
    I9: t("reports.I9"),
    C1: t("reports.C1"),
    C2: t("reports.C2"),
    C3: t("reports.C3"),
    C4: t("reports.C4"),
    C5: t("reports.C5"),
    C6: t("reports.C6"),
    B1: t("reports.B1"),
    B2: t("reports.B2"),
    B3: t("reports.B3"),
    B4: t("reports.B4"),
  }
}
