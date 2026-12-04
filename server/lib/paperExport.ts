/**
 * Paper export renderers. Pure functions over a plain data structure so the
 * HTTP layer only has to decide access and whether answers are included.
 *
 * PDF: PDFKit with an embedded DejaVu Sans font (Latin/Greek/Cyrillic; the
 * font is bundled so output does not depend on system fonts).
 * DOCX: the `docx` package, with a right-aligned marks tab and a page footer.
 */
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  PageBreak,
  PageNumber,
  Packer,
  Paragraph,
  TabStopType,
  TextRun,
} from 'docx'

export interface ExportQuestion {
  number: number
  text: string
  options: string[] | null
  marks: number
  answer: string | null
  explanation: string | null
  sourceRef: string | null
}

export interface ExportSection {
  title: string
  instructions: string | null
  questions: ExportQuestion[]
}

export interface ExportPaper {
  title: string
  subject: string | null
  classLevel: string | null
  board: string | null
  durationMinutes: number | null
  instructions: string | null
  totalMarks: number
  teacherName: string
  institution: string | null
  includeAnswers: boolean
  sections: ExportSection[]
}

const FONT_REGULAR = fileURLToPath(new URL('../assets/fonts/DejaVuSans.ttf', import.meta.url))
const FONT_BOLD = fileURLToPath(new URL('../assets/fonts/DejaVuSans-Bold.ttf', import.meta.url))
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']

function metaLine(paper: ExportPaper): string {
  return [paper.subject, paper.classLevel, paper.board].filter(Boolean).join(' · ')
}

function marksLine(paper: ExportPaper): string {
  const parts = [`Maximum marks: ${paper.totalMarks}`]
  if (paper.durationMinutes) parts.push(`Time allowed: ${paper.durationMinutes} minutes`)
  return parts.join(' · ')
}

// ---------------- PDF ----------------

export function buildPdf(paper: ExportPaper): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 50, bottom: 54, left: 52, right: 52 },
      bufferPages: true,
      info: {
        Title: paper.title,
        Author: paper.teacherName,
        Subject: metaLine(paper),
        Creator: 'TPG — Test Paper Generator',
      },
    })
    doc.registerFont('body', FONT_REGULAR)
    doc.registerFont('bold', FONT_BOLD)

    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const left = doc.page.margins.left
    const width = doc.page.width - left - doc.page.margins.right
    const rule = (gap = 8) => {
      const y = doc.y + 2
      doc
        .moveTo(left, y)
        .lineTo(left + width, y)
        .strokeColor('#b9bec7')
        .lineWidth(0.8)
        .stroke()
      doc.y = y + gap
    }

    // Header
    if (paper.institution) {
      doc.font('body').fontSize(9).fillColor('#555555').text(paper.institution.toUpperCase(), {
        align: 'center',
        characterSpacing: 0.8,
      })
      doc.moveDown(0.4)
    }
    doc.font('bold').fontSize(17).fillColor('#111111').text(paper.title, { align: 'center' })
    if (metaLine(paper)) {
      doc.moveDown(0.25)
      doc.font('body').fontSize(10).fillColor('#333333').text(metaLine(paper), { align: 'center' })
    }
    doc.moveDown(0.2)
    doc.font('body').fontSize(9.5).fillColor('#444444').text(marksLine(paper), { align: 'center' })
    doc.moveDown(0.7)
    rule(12)

    if (paper.instructions) {
      doc.font('body').fontSize(9.5).fillColor('#222222').text('Instructions', { continued: false })
      doc.moveDown(0.15)
      doc.font('body').fontSize(9.5).fillColor('#444444').text(paper.instructions, { lineGap: 1.5 })
      doc.moveDown(0.6)
    }

    // Questions
    for (const section of paper.sections) {
      doc.font('bold').fontSize(12).fillColor('#111111').text(section.title)
      if (section.instructions) {
        doc.moveDown(0.15)
        doc.font('body').fontSize(9).fillColor('#555555').text(section.instructions, { lineGap: 1 })
      }
      doc.moveDown(0.5)

      if (section.questions.length === 0) {
        doc.font('body').fontSize(9.5).fillColor('#666666').text('No questions in this section.')
        doc.moveDown(0.8)
        continue
      }

      for (const q of section.questions) {
        doc
          .font('body')
          .fontSize(10.5)
          .fillColor('#111111')
          .text(`${q.number}. ${q.text}  [${q.marks}]`, { lineGap: 1.6 })
        if (q.options && q.options.length > 0) {
          doc.moveDown(0.2)
          q.options.forEach((option, index) => {
            doc
              .font('body')
              .fontSize(10)
              .fillColor('#333333')
              .text(`${OPTION_LETTERS[index] ?? index + 1}. ${option}`, { indent: 16, lineGap: 1.2 })
          })
        }
        doc.moveDown(0.65)
      }
    }

    // Answer key
    if (paper.includeAnswers) {
      doc.addPage()
      doc.font('bold').fontSize(14).fillColor('#111111').text('Answer Key', { align: 'center' })
      doc.moveDown(0.5)
      rule(12)

      for (const section of paper.sections) {
        if (section.questions.length === 0) continue
        doc.font('bold').fontSize(10.5).fillColor('#111111').text(section.title)
        doc.moveDown(0.35)
        for (const q of section.questions) {
          doc.font('bold').fontSize(9.5).fillColor('#111111').text(`${q.number}. `, { continued: true })
          doc.font('body').fillColor('#222222').text(q.answer ?? 'No answer recorded.')
          if (q.explanation) {
            doc.font('body').fontSize(8.5).fillColor('#555555').text(q.explanation, { lineGap: 1 })
          }
          if (q.sourceRef) {
            doc.font('body').fontSize(8).fillColor('#777777').text(`Source: ${q.sourceRef}`)
          }
          doc.moveDown(0.5)
        }
        doc.moveDown(0.4)
      }
    }

    // Page numbers. Temporarily zero the bottom margin so the footer can sit
    // inside it without triggering a new page.
    const range = doc.bufferedPageRange()
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i)
      const bottomMargin = doc.page.margins.bottom
      doc.page.margins.bottom = 0
      doc
        .font('body')
        .fontSize(8)
        .fillColor('#777777')
        .text(`Page ${i + 1} of ${range.count}`, left, doc.page.height - 34, {
          width,
          align: 'center',
          lineBreak: false,
        })
      doc.page.margins.bottom = bottomMargin
    }

    doc.end()
  })
}

// ---------------- DOCX ----------------

function runs(
  text: string,
  opts: { size?: number; bold?: boolean; italics?: boolean; color?: string } = {},
): TextRun[] {
  const lines = text.split(/\r?\n/)
  return lines.map(
    (line, index) =>
      new TextRun({
        text: line,
        size: opts.size,
        bold: opts.bold,
        italics: opts.italics,
        color: opts.color,
        break: index > 0 ? 1 : undefined,
      }),
  )
}

function divider(): Paragraph {
  return new Paragraph({
    spacing: { after: 140 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'B9BEC7', space: 1 } },
  })
}

export async function buildDocx(paper: ExportPaper): Promise<Buffer> {
  const children: Paragraph[] = []

  if (paper.institution) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 60 },
        children: runs(paper.institution.toUpperCase(), { size: 18, color: '555555' }),
      }),
    )
  }
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [new TextRun({ text: paper.title, bold: true, size: 34 })],
    }),
  )
  if (metaLine(paper)) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 40 },
        children: runs(metaLine(paper), { size: 20, color: '333333' }),
      }),
    )
  }
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: runs(marksLine(paper), { size: 19, color: '444444' }),
    }),
  )
  children.push(divider())

  if (paper.instructions) {
    children.push(
      new Paragraph({
        spacing: { after: 60 },
        children: [new TextRun({ text: 'Instructions', bold: true, size: 19 })],
      }),
    )
    children.push(
      new Paragraph({
        spacing: { after: 160 },
        children: runs(paper.instructions, { size: 19, color: '444444' }),
      }),
    )
  }

  for (const section of paper.sections) {
    children.push(
      new Paragraph({
        spacing: { before: 200, after: 60 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'C9CDD4', space: 1 } },
        children: [new TextRun({ text: section.title, bold: true, size: 24 })],
      }),
    )
    if (section.instructions) {
      children.push(
        new Paragraph({
          spacing: { after: 100 },
          children: runs(section.instructions, { size: 18, italics: true, color: '555555' }),
        }),
      )
    }

    if (section.questions.length === 0) {
      children.push(
        new Paragraph({
          spacing: { after: 160 },
          children: runs('No questions in this section.', { size: 19, color: '666666' }),
        }),
      )
      continue
    }

    for (const q of section.questions) {
      const questionRuns = runs(`${q.number}. ${q.text}`, { size: 21 })
      children.push(
        new Paragraph({
          tabStops: [{ type: TabStopType.RIGHT, position: 9600 }],
          spacing: { after: 60 },
          children: [
            ...questionRuns,
            new TextRun({ text: `\t[${q.marks}]`, size: 19, color: '444444' }),
          ],
        }),
      )
      if (q.options && q.options.length > 0) {
        q.options.forEach((option, index) => {
          children.push(
            new Paragraph({
              indent: { left: 360 },
              spacing: { after: 30 },
              children: runs(`${OPTION_LETTERS[index] ?? index + 1}. ${option}`, {
                size: 20,
                color: '333333',
              }),
            }),
          )
        })
      }
      children.push(new Paragraph({ spacing: { after: 80 } }))
    }
  }

  if (paper.includeAnswers) {
    children.push(new Paragraph({ children: [new PageBreak()] }))
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [new TextRun({ text: 'Answer Key', bold: true, size: 28 })],
      }),
    )
    children.push(divider())

    for (const section of paper.sections) {
      if (section.questions.length === 0) continue
      children.push(
        new Paragraph({
          spacing: { before: 160, after: 60 },
          children: [new TextRun({ text: section.title, bold: true, size: 21 })],
        }),
      )
      for (const q of section.questions) {
        children.push(
          new Paragraph({
            spacing: { after: 40 },
            children: [
              new TextRun({ text: `${q.number}. Answer: `, bold: true, size: 19 }),
              ...runs(q.answer ?? 'No answer recorded.', { size: 19, color: '222222' }),
            ],
          }),
        )
        if (q.explanation) {
          children.push(
            new Paragraph({
              indent: { left: 240 },
              spacing: { after: 30 },
              children: runs(q.explanation, { size: 17, color: '555555' }),
            }),
          )
        }
        if (q.sourceRef) {
          children.push(
            new Paragraph({
              indent: { left: 240 },
              spacing: { after: 80 },
              children: runs(`Source: ${q.sourceRef}`, { size: 16, color: '777777' }),
            }),
          )
        }
      }
    }
  }

  const doc = new Document({
    creator: 'TPG — Test Paper Generator',
    title: paper.title,
    description: metaLine(paper),
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: 21, color: '111111' },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1080, bottom: 1080, left: 1080, right: 1080 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES],
                    size: 16,
                    color: '666666',
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  })

  return Packer.toBuffer(doc)
}
