"use client"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@chatbotx.io/ui/components/ui/accordion"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  ChartColumn,
  Handshake,
  Lightbulb,
  type LucideIcon,
  Smile,
  Tags,
  TriangleAlert,
} from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { priorities, sentiment, verdicts } from "../lib/labels"
import type { IntelligenceResource } from "../schema/resource"
import { EvidenceLinks } from "./evidence-links"

function Section({
  value,
  icon: Icon,
  title,
  count,
  children,
}: {
  value: string
  icon: LucideIcon
  title: string
  count?: number
  children: ReactNode
}) {
  return (
    <AccordionItem value={value}>
      <AccordionTrigger
        className="items-center gap-2 py-3"
        disabled={count === 0}
      >
        <Icon className="size-4 text-muted-foreground" />
        <span className="flex-1">{title}</span>
        {count !== undefined && (
          <span className="text-muted-foreground tabular-nums">{count}</span>
        )}
      </AccordionTrigger>
      <AccordionContent className="divide-y [overflow-wrap:anywhere] [&>div]:py-2">
        {children}
      </AccordionContent>
    </AccordionItem>
  )
}

export function AnalysisDetails({
  analysis,
  workspaceId,
  conversationId,
}: {
  analysis: NonNullable<IntelligenceResource["analysis"]>
  workspaceId: string
  conversationId: string
}) {
  const t = useTranslations("conversationIntelligence")
  const details = analysis.details
  if (!details) {
    return null
  }
  const evidence = { analysisId: analysis.id, workspaceId, conversationId }
  return (
    <Accordion
      className="border-t"
      defaultValue={["findings"]}
      key={analysis.id}
      multiple
    >
      <Section
        count={details.findings.length}
        icon={TriangleAlert}
        title={t("findings")}
        value="findings"
      >
        {details.findings.map((finding) => (
          <div
            className="space-y-2"
            key={JSON.stringify([finding.code, finding.reason, finding.refs])}
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-medium">
                {finding.title ?? t("finding")}
              </span>
              <Badge
                variant={
                  finding.priority === "URGENT" ? "destructive" : "outline"
                }
              >
                {t(priorities[finding.priority])}
              </Badge>
            </div>
            <p className="text-muted-foreground">{finding.reason}</p>
            {finding.suggestedAction && (
              <p className="border-s-2 ps-3">{finding.suggestedAction}</p>
            )}
            <EvidenceLinks {...evidence} refs={finding.refs} />
          </div>
        ))}
      </Section>
      <Section
        count={details.commitments.length}
        icon={Handshake}
        title={t("commitments")}
        value="commitments"
      >
        {details.commitments.map((item) => (
          <div key={JSON.stringify([item.key, item.refs, item.description])}>
            <p>{item.description}</p>
            {item.responsibleParty && (
              <p className="text-muted-foreground">{item.responsibleParty}</p>
            )}
            <EvidenceLinks {...evidence} refs={item.refs} />
          </div>
        ))}
      </Section>
      {details.improvements && (
        <Section
          count={details.improvements.length}
          icon={Lightbulb}
          title={t("improvements")}
          value="improvements"
        >
          {details.improvements.map((item) => (
            <div key={JSON.stringify([item.suggestion, item.refs])}>
              <p>{item.suggestion}</p>
              <EvidenceLinks {...evidence} refs={item.refs} />
            </div>
          ))}
        </Section>
      )}
      <Section icon={Smile} title={t("sentiment")} value="sentiment">
        <p>{t(sentiment[details.sentiment])}</p>
      </Section>
      <Section
        count={details.topics.length}
        icon={Tags}
        title={t("topics")}
        value="topics"
      >
        <p>{details.topics.join(", ")}</p>
      </Section>
      {!!details.evaluations.length && (
        <Section
          count={details.evaluations.length}
          icon={ChartColumn}
          title={t("evaluations")}
          value="evaluations"
        >
          {details.evaluations.map((item) => (
            <div
              className="space-y-1"
              key={JSON.stringify([
                item.kind,
                item.participant,
                item.criterion,
                item.refs,
              ])}
            >
              <p className="font-medium">
                {item.participant} · {item.criterion}
              </p>
              {item.result && (
                <Badge
                  variant={item.result === "FAIL" ? "destructive" : "secondary"}
                >
                  {t(verdicts[item.result])}
                </Badge>
              )}
              <p>{item.assessment}</p>
              <EvidenceLinks {...evidence} refs={item.refs} />
            </div>
          ))}
        </Section>
      )}
    </Accordion>
  )
}
