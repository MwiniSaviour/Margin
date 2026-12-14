// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { convertDocx } from "./docx";

const require = createRequire(import.meta.url);
const JSZip = require("jszip");

async function wordDocument() {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("_rels/.rels", `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/document.xml", `${xml}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + '<w:body><w:p><w:r><w:t>Quarterly report</w:t></w:r></w:p><w:sectPr/></w:body></w:document>');
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("docx conversion", () => {
  it("converts a Blob-backed Word document into PDF bytes", async () => {
    const bytes = await wordDocument();
    const result = await convertDocx(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
      new AbortController().signal);
    expect(result.data.length).toBeGreaterThan(100);
  });
});
