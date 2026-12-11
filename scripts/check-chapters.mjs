#!/usr/bin/env node
/**
 * Chapter-detection checks that do not need a database or a real PDF.
 *
 * Run with: node scripts/check-chapters.mjs
 */
import assert from 'node:assert/strict'
import { detectChapters, findToc } from '../server/services/chapters.ts'

function makePages(total, texts) {
  return Array.from({ length: total }, (_, i) => ({
    page: i + 1,
    text: texts.get(i + 1) ?? '',
  }))
}

// --- A split-heading book with a tabular TOC and an answers table ----------
const computerTexts = new Map([
  [
    2,
    `Contents
Unit Topic Page
1 | Introduction to Systems 1
2 | Number Systems 24
3 | Digital Systems and Logic Design 47
4 | System Troubleshooting 69`,
  ],
  [4, 'Introduction to Systems\nStudent Learning Outcomes\nDefine systems and their objectives.'],
  [27, 'UNIT\n2\nNumber Systems\nStudent Learning Outcomes\nDescribe binary and decimal numbers.'],
  [50, 'UNIT\n3\nDigital Systems and Logic Design\nStudent Learning Outcomes\nExplain logic gates.'],
  [72, 'UNIT\n4\nSystem Troubleshooting\nStudent Learning Outcomes\nIdentify common faults.'],
  [
    264,
    `Unit 5
10
Unit 4
10
Unit 3
10
Unit 2
10
Unit 1
10
4
2 o
= Ss`,
  ],
])
const computerPages = makePages(264, computerTexts)
const computerToc = findToc(computerPages)
assert.equal(computerToc.entries.length, 4, 'computer TOC entries')
assert.equal(computerToc.entries[0].title, 'Introduction to Systems')

const computerChapters = detectChapters(computerPages)
assert.deepEqual(
  computerChapters.map((chapter) => chapter.number),
  [1, 2, 3, 4],
  'answers-table Unit 1 must not become a chapter',
)
assert.equal(computerChapters[0].page, 4)
assert.equal(computerChapters[1].page, 27)
assert.equal(computerChapters[3].title, 'System Troubleshooting')

// --- A "Chapter N- Title" TOC with subject-numbered rows -------------------
const biologyToc = `Table of Contents
Chapter 1- THE SCIENCE OF BIOLOGY
1.1- Biology and its Branches
Chapter 2- BIODIVERSITY 24)
2.1- Biodiversity
Chapter 3-THECELL , ‘@)
3.1- Cell 38
Chapter 4- CYCLE 59
4.1- Cell Cycle 59
- Chapter 5- TISSUES, ORGANS, AND ORGAN SYSTEMS 75
24- History of Classification
Chapter 9- PLANT PHYSIOLOG 129
`
const biologyTexts = new Map([
  [3, biologyToc],
  [5, 'Chapter 1\nTHE SCIENCE OF BIOLOGY\nAfter studying this chapter, students will be able to define biology.'],
  [30, 'Chapter 2\nBIODIVERSITY\nAfter studying this chapter, students will be able to classify organisms.'],
  [45, 'Chapter 3\nTHE CELL\nAfter studying this chapter, students will be able to describe the cell.'],
  [65, 'Chapter 4\nTHE CELL CYCLE\nAfter studying this chapter, students will be able to describe mitosis.'],
  [81, 'Chapter 5\nTISSUES, ORGANS, AND ORGAN SYSTEMS\nAfter studying this chapter, students will be able to describe tissues.'],
  [135, 'Chapter 9\nPLANT PHYSIOLOGY\nAfter studying this chapter, students will be able to describe photosynthesis.'],
])
const biologyPages = makePages(160, biologyTexts)
const biologyTocResult = findToc(biologyPages)
assert.equal(biologyTocResult.entries.length, 6, 'biology chapter-style TOC rows')
assert.deepEqual(
  biologyTocResult.entries.map((entry) => entry.number),
  [1, 2, 3, 4, 5, 9],
  'spurious numbered rows must not shadow chapter rows',
)
assert.equal(biologyTocResult.entries[1].printedPage, 24, 'page number with OCR punctuation')
assert.equal(biologyTocResult.entries[5].printedPage, 129)

const biologyChapters = detectChapters(biologyPages)
assert.deepEqual(
  biologyChapters.map((chapter) => chapter.number),
  [1, 2, 3, 4, 5, 9],
)
assert.equal(biologyChapters[0].page, 5)
assert.equal(biologyChapters[1].page, 30)
assert.equal(biologyChapters[2].title, 'THE CELL', 'OCR-split TOC title repaired from opener')
assert.equal(biologyChapters[3].title, 'THE CELL CYCLE', 'truncated TOC title repaired from opener')
assert.equal(biologyChapters[5].title, 'PLANT PHYSIOLOGY', 'one-letter TOC truncation repaired from opener')

console.log('Chapter detection: PASS')
