/**
 * Word (.docx) writer.
 *
 * Takes the plain-JSON document model the renderer builds by walking the
 * rendered export DOM (see buildDocxModel in public/js/app.js) and turns it
 * into a real OOXML package via the `docx` package.
 *
 * Why a model instead of HTML: the main process has no DOM, and pulling in an
 * HTML parser just to re-derive what the renderer already has in front of it
 * would be a second, divergent implementation. The renderer owns parsing, this
 * file owns OOXML — and because the model is plain JSON, this module requires
 * nothing from Electron and can be unit-tested with bare node.
 */
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  ExternalHyperlink,
  Table,
  TableRow,
  TableCell,
  HeadingLevel,
  AlignmentType,
  BorderStyle,
  WidthType,
  LevelFormat,
  ShadingType,
  VerticalAlign,
  convertInchesToTwip,
  convertMillimetersToTwip,
} = require('docx');

// Layout constants (twips = 1/20 pt unless noted)
const LIST_INDENT = 480; // per nesting level
const QUOTE_INDENT = 360; // per blockquote level
const HANGING = 360;
const MAX_LEVEL = 4; // deeper lists collapse onto the last numbering level

// A4 minus 1" margins, in CSS pixels at 96dpi — the widest an image may render
const MAX_IMAGE_PX = 600;

const HEADING_BY_LEVEL = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

const CODE_FILL = 'F6F8FA';
const CODE_COLOR = '24292F';
const RULE_COLOR = 'D0D7DE';
const LINK_COLOR = '0969DA';

// Word only understands a handful of raster formats; anything else degrades to
// its alt text rather than producing a package Word refuses to open.
const IMAGE_TYPE_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
};

// Schemes Word can round-trip as a real hyperlink. Anything else (relative
// paths to sibling .md files, bare anchors) keeps the link styling but no
// target, which is better than writing a relationship Word chokes on.
const LINKABLE = /^(https?|mailto|ftp|file|tel):/i;

function bulletLevels() {
  const glyphs = ['•', '◦', '▪', '‣', '⁃'];
  return glyphs.map((text, level) => ({
    level,
    format: LevelFormat.BULLET,
    text,
    alignment: AlignmentType.LEFT,
  }));
}

function decimalLevels() {
  return [0, 1, 2, 3, 4].map((level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
  }));
}

function listIndent(block) {
  const level = Math.min(block.level || 0, MAX_LEVEL);
  return {
    left: LIST_INDENT * (level + 1) + QUOTE_INDENT * (block.quote || 0),
    hanging: HANGING,
  };
}

function blockIndent(block) {
  const left = LIST_INDENT * (block.indent || 0) + QUOTE_INDENT * (block.quote || 0);
  return left ? { left } : undefined;
}

function quoteBorder(block) {
  if (!block.quote) return undefined;
  return {
    left: { style: BorderStyle.SINGLE, size: 18, color: RULE_COLOR, space: 12 },
  };
}

function decodeImage(img) {
  const type = IMAGE_TYPE_BY_MIME[String(img.mime || '').toLowerCase()];
  if (!type || !img.data) return null;
  let data;
  try {
    data = Buffer.from(img.data, 'base64');
  } catch {
    return null;
  }
  if (!data.length) return null;

  let width = Number(img.w) || 0;
  let height = Number(img.h) || 0;
  if (!(width > 0) || !(height > 0)) {
    width = 480;
    height = 320;
  }
  if (width > MAX_IMAGE_PX) {
    height = Math.round((height * MAX_IMAGE_PX) / width);
    width = MAX_IMAGE_PX;
  }
  return { data, type, width: Math.max(1, Math.round(width)), height: Math.max(1, height) };
}

/** One model run → one or more docx runs (a link wraps its text run). */
function toRuns(run, base) {
  if (!run) return [];
  if (run.br) return [new TextRun({ text: '', break: 1 })];

  if (run.img) {
    const img = decodeImage(run.img);
    if (img) {
      return [
        new ImageRun({
          type: img.type,
          data: img.data,
          transformation: { width: img.width, height: img.height },
          altText: run.img.alt
            ? { name: run.img.alt, title: run.img.alt, description: run.img.alt }
            : undefined,
        }),
      ];
    }
    // Unsupported format (SVG, WebP…): keep the caption so nothing vanishes
    const alt = run.img.alt || '图片';
    return [new TextRun({ ...base, text: `[${alt}]`, italics: true, color: '6E7781' })];
  }

  const text = run.text || '';
  if (!text) return [];

  const opts = { ...base, text };
  if (run.b) opts.bold = true;
  if (run.i) opts.italics = true;
  if (run.del) opts.strike = true;
  if (run.sup) opts.superScript = true;
  if (run.sub) opts.subScript = true;
  if (run.mark) opts.highlight = 'yellow';
  if (run.code) {
    opts.font = 'Consolas';
    opts.color = CODE_COLOR;
    opts.shading = { type: ShadingType.CLEAR, color: 'auto', fill: 'F0F1F3' };
  }

  if (run.link) {
    opts.color = LINK_COLOR;
    opts.underline = {};
    const child = new TextRun(opts);
    return LINKABLE.test(run.link)
      ? [new ExternalHyperlink({ children: [child], link: run.link })]
      : [child];
  }
  return [new TextRun(opts)];
}

function runsToDocx(runs, base) {
  const out = [];
  for (const run of runs || []) out.push(...toRuns(run, base));
  return out;
}

function hasContent(runs) {
  return (runs || []).some((r) => r.img || r.br || (r.text && r.text.trim()));
}

function paragraph(block, extra) {
  return new Paragraph({
    children: runsToDocx(block.runs, extra && extra.runBase),
    ...(extra && extra.props),
  });
}

function headingParagraph(block) {
  const level = Math.min(Math.max(Number(block.level) || 1, 1), 6);
  return new Paragraph({
    heading: HEADING_BY_LEVEL[level - 1],
    spacing: { before: level <= 2 ? 320 : 240, after: 140 },
    indent: blockIndent(block),
    children: runsToDocx(block.runs),
  });
}

function codeParagraph(block) {
  const lines = String(block.text || '').replace(/\n+$/, '').split('\n');
  const children = [];
  lines.forEach((line, i) => {
    // A code block is one paragraph with soft breaks so the shading covers the
    // whole listing instead of striping every line separately.
    children.push(
      new TextRun({
        text: line,
        font: 'Consolas',
        size: 18,
        color: CODE_COLOR,
        break: i === 0 ? undefined : 1,
      })
    );
  });
  return new Paragraph({
    children,
    style: 'MdCode',
    indent: blockIndent(block),
  });
}

function hrParagraph() {
  return new Paragraph({
    spacing: { before: 200, after: 200 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: RULE_COLOR, space: 1 } },
    children: [],
  });
}

function listParagraph(block) {
  const level = Math.min(block.level || 0, MAX_LEVEL);
  const props = {
    spacing: { before: 40, after: 40 },
    border: quoteBorder(block),
  };

  if (block.task === true || block.task === false) {
    // Word's real checkbox is a content control; a glyph survives every reader
    // and keeps the .docx plain, so task items become ☑ / ☐ text.
    return new Paragraph({
      ...props,
      indent: listIndent(block),
      children: [
        new TextRun({ text: block.task ? '☑  ' : '☐  ' }),
        ...runsToDocx(block.runs),
      ],
    });
  }

  return new Paragraph({
    ...props,
    indent: listIndent(block),
    numbering: {
      reference: block.ordered ? 'md-ol' : 'md-ul',
      level,
      instance: block.listId || 0,
    },
    children: runsToDocx(block.runs),
  });
}

function cellParagraph(runs, align) {
  return new Paragraph({
    spacing: { before: 20, after: 20 },
    alignment:
      align === 'center'
        ? AlignmentType.CENTER
        : align === 'right'
          ? AlignmentType.RIGHT
          : undefined,
    children: runsToDocx(runs),
  });
}

function tableCell(runs, align, header) {
  return new TableCell({
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 60, bottom: 60, left: 108, right: 108 },
    shading: header ? { type: ShadingType.CLEAR, color: 'auto', fill: CODE_FILL } : undefined,
    children: [cellParagraph(header ? runs.map((r) => ({ ...r, b: 1 })) : runs, align)],
  });
}

function tableBlock(block) {
  const align = block.align || [];
  const rows = [];
  if (Array.isArray(block.head) && block.head.length) {
    rows.push(
      new TableRow({
        tableHeader: true,
        children: block.head.map((runs, i) => tableCell(runs, align[i], true)),
      })
    );
  }
  for (const row of block.rows || []) {
    rows.push(new TableRow({ children: row.map((runs, i) => tableCell(runs, align[i], false)) }));
  }
  if (!rows.length) return null;

  const border = { style: BorderStyle.SINGLE, size: 4, color: RULE_COLOR };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    indent: block.quote
      ? { size: QUOTE_INDENT * block.quote, type: WidthType.DXA }
      : undefined,
    borders: {
      top: border,
      bottom: border,
      left: border,
      right: border,
      insideHorizontal: border,
      insideVertical: border,
    },
    rows,
  });
}

function blockToDocx(block) {
  switch (block && block.t) {
    case 'h':
      return hasContent(block.runs) ? headingParagraph(block) : null;
    case 'li':
      return listParagraph(block);
    case 'code':
      return codeParagraph(block);
    case 'hr':
      return hrParagraph();
    case 'table':
      return tableBlock(block);
    case 'p':
      if (!hasContent(block.runs)) return null;
      return paragraph(block, {
        props: {
          spacing: { before: 80, after: 120 },
          indent: blockIndent(block),
          border: quoteBorder(block),
        },
      });
    default:
      return null;
  }
}

/**
 * Word needs a table and the paragraph after it to be separated, otherwise two
 * adjacent tables merge into one. Insert an empty spacer paragraph between.
 */
function withTableSpacers(children) {
  const out = [];
  children.forEach((child, i) => {
    out.push(child);
    if (child instanceof Table) {
      const next = children[i + 1];
      if (!next || next instanceof Table) out.push(new Paragraph({ text: '' }));
    }
  });
  return out;
}

function buildDocument(model) {
  const blocks = Array.isArray(model && model.blocks) ? model.blocks : [];
  const children = withTableSpacers(
    blocks.map(blockToDocx).filter((c) => c !== null && c !== undefined)
  );
  if (!children.length) children.push(new Paragraph({ text: '' }));

  return new Document({
    title: model && model.title ? String(model.title) : undefined,
    creator: 'Markdown本地编辑器',
    description: model && model.title ? String(model.title) : undefined,
    styles: {
      default: {
        document: {
          run: { font: { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '微软雅黑' }, size: 22 },
          paragraph: { spacing: { line: 300, lineRule: 'auto' } },
        },
      },
      paragraphStyles: [
        {
          id: 'MdCode',
          name: 'Markdown Code Block',
          basedOn: 'Normal',
          quickFormat: false,
          run: { font: 'Consolas', size: 18, color: CODE_COLOR },
          paragraph: {
            spacing: { before: 140, after: 140, line: 260, lineRule: 'auto' },
            shading: { type: ShadingType.CLEAR, color: 'auto', fill: CODE_FILL },
            border: {
              top: { style: BorderStyle.SINGLE, size: 4, color: RULE_COLOR, space: 6 },
              bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE_COLOR, space: 6 },
              left: { style: BorderStyle.SINGLE, size: 4, color: RULE_COLOR, space: 6 },
              right: { style: BorderStyle.SINGLE, size: 4, color: RULE_COLOR, space: 6 },
            },
          },
        },
      ],
    },
    numbering: {
      config: [
        { reference: 'md-ul', levels: bulletLevels() },
        { reference: 'md-ol', levels: decimalLevels() },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: convertMillimetersToTwip(210),
              height: convertMillimetersToTwip(297),
            },
            margin: {
              top: convertInchesToTwip(1),
              bottom: convertInchesToTwip(1),
              left: convertInchesToTwip(1),
              right: convertInchesToTwip(1),
            },
          },
        },
        children,
      },
    ],
  });
}

/** Model → .docx bytes. Rejects only on a genuinely malformed model. */
async function buildDocxBuffer(model) {
  return Packer.toBuffer(buildDocument(model));
}

module.exports = { buildDocxBuffer };
