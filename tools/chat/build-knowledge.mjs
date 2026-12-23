/**
 * Writes worker/knowledge.json: what the chat knows about Lasse, taken from the
 * same data files the pages are built from. Runs with every build, so a new
 * project or job is known to the chat automatically.
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const server = await createServer({
	server: { middlewareMode: true, hmr: false, watch: null },
	appType: 'custom',
	logLevel: 'error',
	cacheDir: join(tmpdir(), 'portfolio-knowledge'),
	optimizeDeps: { noDiscovery: true, include: [] }
});

const load = async (name) => {
	let value;
	const { default: store } = await server.ssrLoadModule(`/src/lib/data/${name}.ts`);
	store.subscribe((v) => (value = v))();
	return value;
};

/** HTML or Markdown -> one line of plain text */
const plain = (text, max) => {
	const line = text
		.replace(/<figure>[\s\S]*?<\/figure>/g, '')
		.replace(/<div class="callout">[\s\S]*?<\/div>/g, '')
		.replace(/<\/(p|li|h2|h3)>/g, '. ')
		.replace(/<[^>]+>/g, '')
		.replace(/&nbsp;/g, ' ')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/\*\*|`/g, '')
		.replace(/\s+/g, ' ')
		.replace(/([.!?:])(\s*\.)+/g, '$1')
		.trim();
	if (line.length <= max) return line;
	const cut = line.slice(0, max);
	return cut.slice(0, cut.lastIndexOf('. ') + 1) || cut;
};

/** project text: introduction first, then his own part and approach, then the rest */
const project = (html, max) => {
	const [intro, ...sections] = html.split(/(?=<h2>)/);
	const first = (section) => /^<h2>(Mein Anteil|Vorgehen|Was ich|Technik|Herausforderungen)/.test(section);
	return plain([intro, ...sections.filter(first), ...sections.filter((x) => !first(x) && !/^<h2>Tech-Stack/.test(x))].join(' '), max);
};

const month = (d) => (d ? `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : 'heute');
const span = (p) => `${month(p.from)}–${month(p.to)}`;

const [home, projects, jobs, education, skills] = await Promise.all(
	['home', 'projects', 'experience', 'education', 'skills'].map(load)
);

const text = [
	'## Kurzprofil',
	home.hero.description,
	'',
	'## Projekte',
	...projects.items.map(
		(p) =>
			`- ${p.name} [Seite: /projects/${p.slug}] (${p.type}, ${span(p.period)}; ${p.skills.map((s) => s.name).join(', ')}): ${project(p.description, 1250)}`
	),
	'',
	'## Berufserfahrung',
	...jobs.items.map(
		(j) =>
			`- ${j.name}, ${j.company} [Seite: /experience/${j.slug}] (${j.contract}, ${span(j.period)}, ${j.location.split(',')[0]}): ${plain(j.description, 700)}`
	),
	'',
	'## Ausbildung',
	...education.items.map(
		(e) =>
			`- ${e.degree}${e.name ? ` ${e.name}` : ''}, ${e.organization} (${span(e.period)}): ${plain(e.description, 400)} Schwerpunkte: ${e.subjects.join(', ')}`
	),
	'',
	'## Skills auf der Website',
	skills.items.map((s) => s.name).join(', ')
].join('\n');

const paths = [
	'/projects', '/experience', '/education', '/skills', '/lebenslauf',
	...projects.items.map((p) => `/projects/${p.slug}`),
	...jobs.items.map((j) => `/experience/${j.slug}`),
	...education.items.map((e) => `/education/${e.slug}`)
];

writeFileSync('worker/knowledge.json', JSON.stringify({ text, paths }, null, '\t') + '\n');
await server.close();
console.log(`chat knowledge: ${text.length} characters, ${paths.length} pages`);
process.exit(0);
