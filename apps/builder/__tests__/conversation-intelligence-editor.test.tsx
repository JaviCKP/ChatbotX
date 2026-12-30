// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import { IssueEditor } from "@/features/conversation-intelligence/components/issue-editor"

const save = vi.hoisted(() => vi.fn())
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { conversationIntelligenceAPI: { commandIssue: save } },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    conversationIntelligenceAPI: {
      getIssue: { queryOptions: () => ({}) },
      get: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({}) }))
vi.mock("@/features/conversation-intelligence/hooks/use-intelligence", () => ({
  useInvalidateIntelligence: () => vi.fn(),
}))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => {
  const wrap = ({ children }: { children: ReactNode }) => <div>{children}</div>
  return {
    Dialog: wrap,
    DialogContent: wrap,
    DialogHeader: wrap,
    DialogTitle: wrap,
  }
})
vi.mock("@chatbotx.io/ui/components/form/select-field", () => ({
  SelectField: () => null,
}))
vi.mock("@/features/conversations/components/filters/filter-rows", () => ({
  OptionRow: () => null,
}))
test("a changed version leaves an editable draft pinned until explicit reload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const node = document.createElement("div")
  document.body.append(node)
  const root = createRoot(node)
  const render = (version: number) =>
    act(() =>
      root.render(
        <IssueEditor
          conversationId="1"
          detail={{
            issue: {
              id: "3",
              title: `Title ${version}`,
              priority: "HIGH",
              version,
              state: "OPEN",
              outcome: "UNKNOWN",
              firstReportedAt: new Date(),
              firstResolvedAt: null,
              canonicalId: null,
              businessKey: null,
              intent: "order",
            },
            occurrences: [],
            commitments: [],
            redirectedFrom: null,
          }}
          onDone={vi.fn()}
          options={[]}
          workspaceId="2"
        />,
      ),
    )
  const click = async (label: string) => {
    const button = Array.from(node.querySelectorAll("button")).find(
      (item) => item.textContent === label,
    )
    if (!button) {
      throw new Error(label)
    }
    await act(() => {
      button.click()
    })
  }
  try {
    await render(1)
    await click("editIssues")
    await render(2)
    expect(node.textContent).toContain("conflict")
    const input = node.querySelector("textarea")
    if (!input) {
      throw new Error("reason")
    }
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(input, "My reason")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    save.mockRejectedValue({ data: { reason: "conflict" } })
    await click("save")
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        title: "Title 1",
        reason: "My reason",
      }),
    )
    expect(input.value).toBe("My reason")
    await click("save")
    expect(save.mock.calls[1]?.[0].operationId).toBe(
      save.mock.calls[0]?.[0].operationId,
    )
    await click("reload")
    await click("editIssues")
    expect(node.querySelector("input")?.value).toBe("Title 2")
  } finally {
    await act(async () => root.unmount())
    node.remove()
    vi.unstubAllGlobals()
  }
})
