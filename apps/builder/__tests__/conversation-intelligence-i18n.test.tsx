// @vitest-environment node
import { NextIntlClientProvider, useTranslations } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test, vi } from "vitest"
import {
  reportLabel,
  reportLabels,
} from "@/features/conversation-intelligence/components/report-labels"
import {
  commandKeys,
  commitmentStates,
  outcomes,
  priorities,
  sentiment,
  stateKeys,
  verdicts,
} from "@/features/conversation-intelligence/lib/labels"
import { messagesByLocale } from "@/i18n/messages"

const internalCodes = /WAITING_BUSINESS|\bcompleted\b|\bnew\b|\bverified\b/u
function Labels() {
  const t = useTranslations("conversationIntelligence")
  const headings = Object.values(reportLabels(t))
  const entries = [
    ...Object.values(commitmentStates),
    ...Object.values(commandKeys),
    ...Object.values(outcomes),
    ...Object.values(priorities),
    ...Object.values(stateKeys),
    ...Object.values(verdicts),
    ...Object.values(sentiment),
  ]
  return (
    <div>
      {headings.join(" ")} {entries.map((key) => t(key)).join(" ")}{" "}
      {reportLabel(t, "O6", "WAITING_BUSINESS")}{" "}
      {reportLabel(t, "O7", "completed")} {reportLabel(t, "C5", "new")}{" "}
      {reportLabel(t, "C5", "verified")} {reportLabel(t, "I9", "7d+")}{" "}
      {t("analysisHistory")} {t("issueHistory")} {t("outdated")}{" "}
      {t("openSource")} {t("invalidRange")} {t("exportFailed")}{" "}
      {t("selectCommitments")} {t("improvements")} {t("finding")}{" "}
      {t("standaloneCommitments")} {t("allIssues")}
    </div>
  )
}
test.each(
  Object.entries(messagesByLocale),
)("renders Insights labels in %s without missing translations", (locale, messages) => {
  const onError = vi.fn()
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={messages}
      onError={onError}
      timeZone="UTC"
    >
      <Labels />
    </NextIntlClientProvider>,
  )
  expect(onError).not.toHaveBeenCalled()
  expect(html).not.toMatch(internalCodes)
})
