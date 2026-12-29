export const intelligenceReportCatalog = [
  ["O1", "outcomes", "count", "period"],
  ["O2", "outcomes", "percent", "period"],
  ["O3", "outcomes", "count", "period"],
  ["O4", "outcomes", "hours", "period"],
  ["O5", "outcomes", "percent", "series"],
  ["O6", "outcomes", "count", "breakdown"],
  ["O7", "outcomes", "count", "breakdown"],
  ["I1", "issues", "count", "current"],
  ["I2", "issues", "count", "current"],
  ["I3", "issues", "count", "current"],
  ["I4", "issues", "count", "current"],
  ["I5", "issues", "count", "period"],
  ["I6", "issues", "count", "period"],
  ["I7", "issues", "count", "series"],
  ["I8", "issues", "count", "current"],
  ["I9", "issues", "count", "current"],
  ["C1", "commitments", "count", "period"],
  ["C2", "commitments", "count", "period"],
  ["C3", "commitments", "count", "current"],
  ["C4", "commitments", "count", "current"],
  ["C5", "commitments", "count", "series"],
  ["C6", "commitments", "count", "current"],
  ["B1", "business", "count", "breakdown"],
  ["B2", "business", "count", "series"],
  ["B3", "business", "count", "breakdown"],
  ["B4", "business", "count", "period"],
] as const
export type IntelligenceReportId = (typeof intelligenceReportCatalog)[number][0]
export type IntelligenceReportTab =
  (typeof intelligenceReportCatalog)[number][1]
export type IntelligenceReportCard = {
  id: IntelligenceReportId
  tab: IntelligenceReportTab
  unit: "count" | "percent" | "hours"
  basis: "period" | "current" | "series" | "breakdown"
  value: number | null
  previous: number | null
  changePercent?: number | null
  rows: {
    label: string
    value: number | null
    series: string | null
    contactId?: string
    conversationId?: string
    findingTitle?: string
    findingCode?: string
  }[]
}
