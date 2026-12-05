#!/usr/bin/env node
// Fails when a web style sheet holds a colour literal outside apps/web/src/styles/_tokens.scss, or a web
// .ts/.tsx file (other than tests) holds one outside apps/web/src/theme.ts. See docs/web-theme.md, "Styles".
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repo = fileURLToPath(new URL('..', import.meta.url))
const srcDir = join(repo, 'apps/web/src')
const tokensFile = 'styles/_tokens.scss'
const themeFile = 'theme.ts'

const namedColours = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
    'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan ' +
    'darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid ' +
    'darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ' +
    'ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow ' +
    'lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
    'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise ' +
    'mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab ' +
    'orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
    'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown ' +
    'seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan ' +
    'teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'
  ).split(' '),
)

// Properties whose values hold names that can collide with a colour name (a font, an animation).
const nonColourProperties =
  /^(font|font-family|content|animation|animation-name|transition|transition-property|will-change|grid-area|grid-template-areas|counter-reset|counter-increment|list-style|list-style-type|quotes)$/i

const filesUnder = (dir, pattern) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(path, pattern)
    return pattern.test(entry.name) ? [path] : []
  })

const blank = (text) => text.replace(/[^\n]/g, ' ')

// Comments, string contents and url() arguments become spaces, so offsets and line numbers stay put.
const strip = (text, isScss) => {
  let out = text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, (s) => s[0] + blank(s.slice(1, -1)) + s[0])
    .replace(/\burl\((?:[^()]|\([^()]*\))*\)/gi, (s) => 'url(' + blank(s.slice(4, -1)) + ')')
  if (isScss) out = out.replace(/\/\/[^\n]*/g, blank)
  return out
}

// `&#9679;` is an HTML character reference and `url(#id)` an element reference, not colours.
const hexAndFunctionsIn = (text) => {
  const value = text.replace(/\burl\([^)]*\)/gi, 'url()')
  const found = []
  for (const m of value.matchAll(/(?<![&\w])#[0-9a-f]+(?![\w-])/gi))
    if ([4, 5, 7, 9].includes(m[0].length)) found.push(m[0])
  for (const m of value.matchAll(/\b(?:rgba?|hsla?)\(/gi)) found.push(m[0])
  return found
}

const namesIn = (value) => value.split(/[\s,()/]+/).filter((token) => namedColours.has(token.toLowerCase()))

const literalsIn = (prop, value) => [
  ...hexAndFunctionsIn(value),
  ...(nonColourProperties.test(prop) || prop.startsWith('$') ? [] : namesIn(value)),
]

const offenders = []

for (const path of filesUnder(srcDir, /\.s?css$/)) {
  const file = relative(srcDir, path).split('\\').join('/')
  if (file === tokensFile) continue
  const text = strip(readFileSync(path, 'utf8'), file.endsWith('.scss'))
  for (const m of text.matchAll(/([$\w-]+)\s*:([^;{}]*)(?=[;}])/g)) {
    for (const literal of literalsIn(m[1], m[2])) {
      const line = text.slice(0, m.index).split('\n').length
      offenders.push(`apps/web/src/${file}:${line}: ${m[1]}: ${literal}`)
    }
  }
}

const cssOffenders = offenders.length

// In code, a colour name only counts in a colour position: a JSX attribute, an object property, or the
// value of a d3 `.attr()` / `.style()` call, whose name says colour.
const colourProperty = /colou?r|fill|stroke|background|border|outline|shadow/i

const nameOf = (node) =>
  node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isJsxNamespacedName?.(node))
    ? node.getText().replace(/^['"`]|['"`]$/g, '')
    : undefined

const colourPositionOf = (node) => {
  const parent = node.parent
  if (ts.isJsxAttribute(parent)) return nameOf(parent.name)
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) return nameOf(parent.name)
  if (ts.isCallExpression(parent) && parent.arguments[1] === node) {
    const callee = parent.expression
    if (ts.isPropertyAccessExpression(callee) && ['attr', 'style'].includes(callee.name.text))
      return nameOf(parent.arguments[0])
  }
  return undefined
}

const isStringPart = (node) =>
  ts.isStringLiteralLike(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node)

for (const path of filesUnder(srcDir, /\.tsx?$/)) {
  const file = relative(srcDir, path).split('\\').join('/')
  if (file === themeFile || /\.test\.tsx?$/.test(file) || file.endsWith('.d.ts')) continue
  const source = ts.createSourceFile(file, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const visit = (node) => {
    if (isStringPart(node)) {
      const prop = colourPositionOf(node)
      const found = [
        ...hexAndFunctionsIn(node.text),
        ...(prop && colourProperty.test(prop) && !nonColourProperties.test(prop) ? namesIn(node.text) : []),
      ]
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      for (const literal of found) offenders.push(`apps/web/src/${file}:${line}: ${literal}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

if (offenders.length) {
  console.error(offenders.join('\n'))
  if (cssOffenders)
    console.error(
      `\n${cssOffenders} colour literal(s) in style sheets outside apps/web/src/${tokensFile}. Use a --color-* ` +
        'token or a palette property from that file (see docs/web-theme.md, "Styles").',
    )
  if (offenders.length > cssOffenders)
    console.error(
      `\n${offenders.length - cssOffenders} colour literal(s) in .ts/.tsx outside apps/web/src/${themeFile}. Use ` +
        `var(--…) from apps/web/src/${tokensFile} where the colour ends up in CSS, else a constant from ` +
        `apps/web/src/${themeFile} (see docs/web-theme.md, "Styles").`,
    )
  process.exit(1)
}
