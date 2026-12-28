import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { OfflineAssetsNotice } from "../src/components/OfflineAssetsBar";

it("exposes a pending app update globally as a status message", () => {
  const html = renderToStaticMarkup(createElement(OfflineAssetsNotice, { message: "Nova versão pronta." }));

  expect(html).toContain('role="status"');
  expect(html).toContain("Nova versão pronta.");
});
