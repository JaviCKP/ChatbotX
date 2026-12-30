"use client"
import {
  intelligenceOutcome,
  intelligencePriority,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import {
  OptionRow,
  type PanelProps,
} from "@/features/conversations/components/filters/filter-rows"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"

import { outcomes, priorities } from "../lib/labels"
export function IntelligenceFilter({ filters, onChange }: PanelProps) {
  const t = useTranslations("conversationIntelligence")
  const workspaceId = useWorkspaceId()
  const capabilities = useQuery(
    orpc.conversationIntelligenceAPI.getCapabilities.queryOptions({
      input: { workspaceId },
    }),
  )
  if (!capabilities.data?.issues) {
    return null
  }
  const toggle = <T extends string>(values: T[] | undefined, value: T) =>
    values?.includes(value)
      ? values.filter((item) => item !== value)
      : [...(values ?? []), value]
  return (
    <details className="rounded border p-2">
      <summary className="cursor-pointer font-medium">{t("title")}</summary>
      <p className="mt-1 text-muted-foreground text-xs">{t("filterHint")}</p>
      <OptionRow
        checked={!!filters.needsAttention}
        onCheckedChange={() =>
          onChange({
            ...filters,
            needsAttention: !filters.needsAttention || undefined,
          })
        }
      >
        {t("needsAttention")}
      </OptionRow>
      <div className="flex items-center justify-between">
        <span>{t("outcome")}</span>
        <Button
          onClick={() =>
            onChange({ ...filters, intelligenceOutcomes: undefined })
          }
          variant="link"
        >
          {t("clear")}
        </Button>
      </div>
      {intelligenceOutcome.options.map((value) => (
        <OptionRow
          checked={filters.intelligenceOutcomes?.includes(value) ?? false}
          key={value}
          onCheckedChange={() =>
            onChange({
              ...filters,
              intelligenceOutcomes: toggle(filters.intelligenceOutcomes, value),
            })
          }
        >
          {t(outcomes[value])}
        </OptionRow>
      ))}
      <div className="flex items-center justify-between">
        <span>{t("priority")}</span>
        <Button
          onClick={() =>
            onChange({ ...filters, intelligencePriorities: undefined })
          }
          variant="link"
        >
          {t("clear")}
        </Button>
      </div>
      {intelligencePriority.options.map((value) => (
        <OptionRow
          checked={filters.intelligencePriorities?.includes(value) ?? false}
          key={value}
          onCheckedChange={() =>
            onChange({
              ...filters,
              intelligencePriorities: toggle(
                filters.intelligencePriorities,
                value,
              ),
            })
          }
        >
          {t(priorities[value])}
        </OptionRow>
      ))}
    </details>
  )
}
