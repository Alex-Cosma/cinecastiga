import { describe, expect, it } from "vitest";
import { ADMIN_TABS, TRAFFIC_VIEWS, viewOf } from "./model";
import { ADMIN_STATUS_VIEWS } from "../../lib/admin/collection";

describe("the administration's pages and the status they ask for", () => {
  // Every page of the admin asks the status API for its own view; a view the API does not know is refused (400), and
  // the page then reads as „status neactualizat”. Știați că was missed this way until 6 December 2026.
  it("has a status view for every tab and sub-page", () => {
    for (const href of [...ADMIN_TABS.map((t) => t.href), ...TRAFFIC_VIEWS.map((v) => v.href)]) {
      expect(ADMIN_STATUS_VIEWS as readonly string[], href).toContain(viewOf(href));
    }
  });
  it("gives the visitors' messages their own tab, before the accounts", () => {
    const hrefs = ADMIN_TABS.map((t) => t.href as string);
    expect(hrefs).toContain("/admin/feedback");
    expect(hrefs.indexOf("/admin/feedback")).toBeLessThan(hrefs.indexOf("/admin/oameni"));
    expect(viewOf("/admin/feedback")).toBe("feedback");
  });
});
