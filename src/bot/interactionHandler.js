const { isRateLimited, recordRequest, getRemainingSeconds } = require('../utils/rateLimiter');
const { splitMessage } = require('../utils/messageUtils');
const { getResponse, getRouterDecision } = require('../agents/aiClient');
const {
  getShortTermHistory,
  searchLongTermMemories,
  saveMemoryAsync
} = require('../utils/memoryService');
const logger = require('../utils/logger');

// ── Static data ───────────────────────────────────────────────────────────────
// Hardcoded from learningcenters.rutgers.edu/about-learning-centers/locations-hours
// Update here if hours or room details change.
 
const HOURS_DATA = {
  fall_spring: {
    label: 'Fall & Spring Semesters',
    note: 'Closed Saturdays. Also closed for winter and spring breaks.',
    rows: [
      { day: 'Monday – Thursday', open: '8:30 a.m.', close: '9:00 p.m.' },
      { day: 'Friday',            open: '8:30 a.m.', close: '5:00 p.m.' },
      { day: 'Saturday',          open: '—',         close: 'Closed'     },
      { day: 'Sunday',            open: '4:00 p.m.', close: '9:00 p.m.' },
    ]
  },
  summer: {
    label: 'Summer Session',
    note: 'Closed Saturdays and Sundays during the summer session.',
    rows: [
      { day: 'Monday – Friday', open: '8:30 a.m.', close: '5:00 p.m.' },
      { day: 'Saturday',        open: '—',         close: 'Closed'     },
      { day: 'Sunday',          open: '—',         close: 'Closed'     },
    ]
  }
};
 
const CAMPUS_DATA = {
  busch: {
    name: 'Busch Learning Center',
    building: 'T. Alexander Pond Science and Engineering Resource Center (SERC), Room 106',
    address: '118 Frelinghuysen Road, Piscataway, NJ 08854',
    phone: '848-445-4322',
    mapsUrl: 'https://maps.rutgers.edu/#/?lat=40.522676741491665&lng=-74.46251154932338&selected=3854&sidebar=true&zoom=17',
    rooms: [
      'SERC 104 — Large study group room (30 people), large monitor, multiple whiteboards',
      'SERC 105A — Small study group room (5 people), large monitor',
    ]
  },
  college_ave: {
    name: 'College Avenue Learning Center',
    building: 'Rutgers Academic Building, West Wing, Room 1125',
    address: '15 Seminary Place, New Brunswick, NJ 08901',
    phone: '848-932-0561',
    mapsUrl: 'https://maps.rutgers.edu/#/?lat=40.522676741491665&lng=-74.46251154932338&selected=3854&sidebar=true&zoom=17',
    rooms: [
      'Collaborative Room 1150A — 30 people, monitor, projector, whiteboards',
      'Collaborative Room 1150B — 30 people, monitor, whiteboards',
      'Conference Room 1245 — 12 people, monitor, whiteboards',
      'Meeting Room 1251 — 6 people, monitor, whiteboards',
    ]
  },
  cook_douglass: {
    name: 'Cook/Douglass Learning Center',
    building: 'Loree Classroom/Office Building, Room 124',
    address: '72 Lipman Drive, New Brunswick, NJ 08901',
    phone: '848-932-1660',
    mapsUrl: 'https://maps.rutgers.edu/#/?lat=40.48324585845102&lng=-74.43524148754256&selected=8432&sidebar=true&zoom=17',
    rooms: [
      'Study Group Spaces — 10–15 people each, reservable',
      'Additional Study Spaces — 10–15 people each, reservable',
    ]
  },
  livingston: {
    name: 'Livingston Learning Center',
    building: 'Tillett Hall, Room 111',
    address: '53 Avenue E, Piscataway, NJ 08854',
    phone: '848-445-0986',
    mapsUrl: 'https://maps.rutgers.edu/#/?lat=40.52168462818824&lng=-74.43567759779887&selected=4146&sidebar=true&zoom=17',
    rooms: [
      'Collaborative Room 111P — 18 people, monitor, whiteboards',
      'Collaborative Rooms 111NP (combined) — 36 people, 2 monitors, whiteboards',
      'Collaborative Rooms 111MNP (combined) — 54 people, 3 monitors, whiteboards',
      'Conference Room 111L — 12 people, monitor, whiteboards',
      'Small Meeting Room 111H — 3 people, dry erase boards',
    ]
  }
};

// ── Tutoring service catalog ──────────────────────────────────────────────────
// Hardcoded from learningcenters.rutgers.edu/student-services (and its subpages).
// Real per-course/per-timeslot tutor availability lives only in Penji (external
// scheduling app) — it's not published anywhere on the site as scrapable data,
// so we never fabricate "is X tutored at Y campus" answers. Instead we match the
// subject the student typed against a service type, describe how that service
// works, and send them to Penji (or the right subpage) to actually book it.
// Update here if service descriptions or the Penji link change.

const TUTORING_SERVICES = [
  {
    key: 'writing',
    label: '✍️ Writing Tutoring',
    match: ['writing', 'essay', 'paper', 'thesis', 'expos', 'composition', 'personal statement'],
    description: 'One-on-one help with brainstorming, organizing ideas, formulating a thesis, structuring paragraphs, and developing an argument. Supports a variety of disciplines and courses, for both undergrad and grad students.',
    formats: 'In-person by appointment and drop-in, online by appointment via Zoom, and asynchronous feedback on Canvas (comments back in 24–48 hrs).',
    eligibility: 'All Rutgers undergraduate and graduate students. Free.',
    bookUrl: 'https://learningcenters.rutgers.edu/student-services/writing-tutoring'
  },
  {
    key: 'coaching',
    label: '🧭 Academic Coaching',
    match: ['coach', 'coaching', 'time management', 'organization', 'study skills', 'motivation'],
    description: 'Comprehensive support to improve academic and self-management skills — time management, organization, and study strategies.',
    formats: 'One-on-one meetings with a professional academic coach, or drop-in group sessions with a peer coach.',
    eligibility: 'All Rutgers undergraduate students. Free.',
    bookUrl: 'https://learningcenters.rutgers.edu/student-services/penji'
  },
  {
    key: 'study_groups',
    label: '👥 Study Groups',
    match: ['study group', 'group study', 'review session'],
    description: 'Peer-led sessions where students work together to review course material and build study strategies — note-taking, problem-solving, and test prep tied to the actual course content.',
    formats: 'In-person and online sessions tied to specific participating courses.',
    eligibility: 'Must be enrolled in a participating course. Free.',
    bookUrl: 'https://learningcenters.rutgers.edu/student-services/penji'
  },
  {
    key: 'graduate',
    label: '🎓 Graduate Student Services',
    match: ['stat', 'statistics', 'gre', 'grad school', 'graduate', 'quantitative', 'spss', 'r studio'],
    description: 'Support for quantitative methods and statistical analysis coursework (study methods, data clean-up, statistical software), plus GRE prep and application guidance.',
    formats: 'Scheduled one-on-one appointments.',
    eligibility: 'Rutgers graduate students. Free.',
    bookUrl: 'https://learningcenters.rutgers.edu/student-services/graduate-students'
  },
  {
    key: 'peer',
    label: '📖 Peer (Course) Tutoring',
    match: [], // fallback — matches everything else (Calculus, Chemistry, etc.)
    description: 'Walk-in group tutoring for many introductory and some upper-level courses, led by students who previously earned an A or B+ in that course. Covers over 50 courses across the New Brunswick campuses.',
    formats: 'Walk-in group format on all 4 campuses, plus online through Penji.',
    eligibility: 'All Rutgers undergraduate students. Free. Limited availability during reading days/finals.',
    bookUrl: 'https://learningcenters.rutgers.edu/student-services/peer-tutoring'
  },
  {
    key: 'cs_lounge',
    label: '💻 Coding & Social Lounge (CSL)',
    match: ['computer science', 'cs1', 'cs2', 'programming', 'coding', 'data structures', 'algorithms', 'rucats'],
    description: 'Run by the CS Department (not the Learning Centers) — a collaborative space where students can get tutoring for most CS classes. Tutors clarify code logic and lecture concepts but do not fix, debug, or write code for you. For CS111/CS112 specifically, RUCATS (also CS-department run) offers dedicated in-person and virtual tutoring.',
    formats: 'Drop-in, in-person at the CSL (Hill Center Annex, Room 252, Busch Campus). RUCATS drop-in tutoring is in Hill Center, Room 248, Busch Campus, plus virtual options.',
    eligibility: 'Rutgers CS students and anyone taking CS coursework. Free.',
    bookUrl: 'https://spec.cs.rutgers.edu/spaces/the-csl/'
  },
];

const PENJI_URL = 'https://learningcenters.rutgers.edu/student-services/penji';

function matchTutoringService(subject) {
  const q = subject.toLowerCase();
  for (const svc of TUTORING_SERVICES) {
    if (svc.match.some((kw) => q.includes(kw))) return svc;
  }
  // fallback: peer/course tutoring (last entry, empty match array)
  return TUTORING_SERVICES[TUTORING_SERVICES.length - 1];
}

// ── Resource catalog ─────────────────────────────────────────────────────────
// Category slug → display name + article list
// Article value = the URL slug after /resources/ on learningcenters.rutgers.edu
// Add or remove articles here as the site changes — no code changes needed elsewhere.

const RESOURCE_CATALOG = {
  'ace-your-exams': {
    label: '🎯 Ace Your Exams',
    articles: [
      { name: 'Managing the Studying and Stress of Finals',  value: 'managing-studying-and-stress-finals' },
      { name: 'Five Steps to Conquering Finals',             value: 'five-steps-conquering-finals' },
      { name: 'Tips for Using Study Guides',                 value: 'tips-using-study-guides' },
      { name: 'Resources for Studying Effectively',          value: 'resources-studying-effectively' },
      { name: 'How to Eat and Sleep Before Exams',           value: 'how-eat-and-sleep-exams' },
      { name: 'Test-Taking Tips',                            value: 'test-taking-tips' },
    ]
  },
  'classroom-basics': {
    label: '📚 Classroom Basics',
    articles: [
      { name: 'Making Friends in Big Classes',               value: 'making-friends-big-classes' },
      { name: 'Let\'s Discuss Online Discussion Boards',     value: 'lets-discuss-online-discussion-boards' },
      { name: 'Bloom\'s Taxonomy: How to Ask Questions During Lectures',     value: 'blooms-taxonomy-how-ask-questions-during-lectures' },
      { name: 'How to Attend Your Professor’s Office Hours', value: 'how-attend-your-professors-office-hours' },
      { name: 'Speaking Up in Class',                        value: 'speaking-class' },
    ]
  },
  'graduate-school': {
    label: '🎓 Graduate School',
    articles: [
      { name: 'Writing a Personal Statement',                value: 'writing-personal-statement' },
      { name: 'Preparing for the GRE',                       value: 'preparing-gre' },
      { name: 'Applying to Graduate or Medical School',      value: 'applying-graduate-or-medical-school' },
      { name: 'Time Management for Graduate Students',       value: 'time-management-graduate-students' },
      { name: 'Writing Your Semester or Yearlong Thesis',    value: 'writing-your-semester-or-yearlong-thesis' },
    ]
  },
  'grammar-fundamentals': {
    label: '✏️ Grammar Fundamentals',
    articles: [
      { name: 'Navigating Nouns and Verbs',                  value: 'navigating-nouns-and-verbs' },
      { name: 'The Rules of Apostrophes',                    value: 'rules-apostrophes' },
      { name: 'In Appreciation of the Em Dash',              value: 'appreciation-em-dash' },
      { name: 'To Comma or Not to Comma?',                   value: 'comma-or-not-comma' },
      { name: '“To Be" or Not "To Be"',                      value: 'to-be-or-not-to-be' },
      { name: 'Modify Your Modifiers',                       value: 'modify-your-modifiers' },
    ]
  },
  'online-learning': {
    label: '💻 Online Learning',
    articles: [
      { name: 'Creating Space for Successful Online Learning',value: 'creating-space-successful-online-learning' },
      { name: 'Let\'s Discuss Online Discussion Boards',      value: 'lets-discuss-online-discussion-boards' },
      { name: 'Increase Productivity With Online Tools and Applications', value: 'increase-productivity-online-tools-and-applications' },
      { name: 'Managing Screen Fatigue',                      value: 'managing-screen-fatigue' },
      { name: 'Tips for Online Courses',                      value: 'tips-online-courses' },
    ]
  },
  'student-wellness': {
    label: '🌿 Student Wellness',
    articles: [
      { name: 'How to Eat and Sleep Before Exams',            value: 'how-eat-and-sleep-exams' },
      { name: 'What to Eat While Studying',                   value: 'what-eat-while-studying' },
      { name: 'Tips for Healthy Student Living',               value: 'tips-healthy-student-living' },
      { name: 'Journaling for Self-Care and Improvement',      value: 'journaling-self-care-and-improvement' },
      { name: 'Practice Meditation for a Calmer Mind',         value: 'practice-meditation-calmer-mind' },
      { name: 'Healthy Nutrition for College Students',        value: 'healthy-nutrition-college-students' },
    ]
  },
  'study-smarter': {
    label: '🧠 Study Smarter',
    articles: [
      { name: 'The CORE Four: Your Secret to Smarter Studying',value: 'core-four-your-secret-smarter-studying' },
      { name: 'Using Class Notes Effectively',                 value: 'using-class-notes-effectively' },
      { name: 'Managing the Studying and Stress of Finals',    value: 'managing-studying-and-stress-finals' },
      { name: 'Tips for Using Study Guides',                   value: 'tips-using-study-guides' },
      { name: 'Gamification of Your Studying',                 value: 'gamification-studying' },
      { name: 'Resources for Studying Effectively',            value: 'resources-studying-effectively' },
    ]
  },
  'tips-successful-students': {
    label: '⭐ Tips for Successful Students',
    articles: [
      { name: 'Staying Productive During Winter Break',        value: 'staying-productive-during-winter-break' },
      { name: 'Using Class Notes Effectively',                 value: 'using-class-notes-effectively' },
      { name: 'How to Build and Maintain Motivation',          value: 'how-build-and-maintain-motivation' },
      { name: 'Should You Switch Your Major?',                 value: 'should-you-switch-your-major' },
    ]
  },
  'writing-tips': {
    label: '📝 Writing Tips',
    articles: [
      { name: 'Writing a Personal Statement',                  value: 'writing-personal-statement' },
      { name: 'Resources for Developing Your Writing Skills',  value: 'resources-developing-your-writing-skills' },
      { name: 'Numbers in Writing',                            value: 'numbers-writing' },
      { name: 'Navigating Nouns and Verbs',                    value: 'navigating-nouns-and-verbs' },
      { name: 'Elevating Your Writing through Language',       value: 'elevating-your-writing-through-language' },
      { name: 'In Appreciation of the Em Dash',                value: 'appreciation-em-dash' },
    ]
  }
};

// ── Article fetch cache ───────────────────────────────────────────────────────
// Cache fetched article HTML for 30 minutes to avoid hammering the site.
const ARTICLE_CACHE_MS = 30 * 60 * 1000;
const _articleCache = new Map(); // slug → { text, fetchedAt }

async function fetchArticleContent(articleSlug) {
  const cached = _articleCache.get(articleSlug);
  if (cached && (Date.now() - cached.fetchedAt) < ARTICLE_CACHE_MS) {
    logger.info('Returning cached article', { articleSlug });
    return cached.text;
  }
 
  const url = `https://learningcenters.rutgers.edu/resources/${articleSlug}`;
 
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      }
    });
 
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
 
    // ── Title ────────────────────────────────────────────────────────────────
    const titleMatch = html.match(/class="f--field f--page-title"[^>]*>([\s\S]*?)<\/(?:div|h1|h2|span)>/i);
    const title = titleMatch
      ? titleMatch[1].replace(/<[^>]+>/g, '').trim()
      : articleSlug.replace(/-/g, ' ');
 
    // ── Body: walk div depth to find exact closing </div> ────────────────────
    const markerIdx = html.indexOf('class="f--field f--rich-text"');
    if (markerIdx === -1) {
      logger.error('Could not find f--rich-text container', { articleSlug });
      return null;
    }
 
    const openTagEnd = html.indexOf('>', markerIdx) + 1;
 
    let depth = 1;
    let i = openTagEnd;
    while (i < html.length && depth > 0) {
      const nextOpen  = html.indexOf('<div',  i);
      const nextClose = html.indexOf('</div>', i);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose) {
        depth++;
        i = nextOpen + 4;
      } else {
        depth--;
        if (depth === 0) {
          i = nextClose;
        } else {
          i = nextClose + 6;
        }
      }
    }
 
    const bodyHtml = html.slice(openTagEnd, i).trim();
 
    if (!bodyHtml || bodyHtml.length < 100) {
      logger.error('Body extraction failed or too short', { articleSlug, length: bodyHtml?.length });
      return null;
    }
 
    // ── Extract images ───────────────────────────────────────────────────────
    // Grab all <img> src attributes from the body, resolve relative URLs,
    // filter out tiny icons/spacers (skip anything with width/height <= 50 in attrs)
    const BASE = 'https://learningcenters.rutgers.edu';
    const imgMatches = [...bodyHtml.matchAll(/<img[^>]+src="([^"]+)"[^>]*>/gi)];
    const images = imgMatches
      .map(m => {
        const src = m[1];
        // Skip data URIs and tracking pixels
        if (src.startsWith('data:')) return null;
        // Resolve relative URLs
        return src.startsWith('http') ? src : `${BASE}${src.startsWith('/') ? '' : '/'}${src}`;
      })
      .filter(Boolean);
 
    // ── Extract YouTube video IDs ────────────────────────────────────────────
    // The site renders YouTube embeds as iframes or uses a custom placeholder text.
    // Catch both patterns:
    //   1. <iframe src="https://www.youtube.com/embed/VIDEO_ID ...">
    //   2. The text pattern seen in output: "id dNlkHtMgcPQ will display here"
    const youtubeIds = new Set();
 
    // iframe embeds
    for (const m of bodyHtml.matchAll(/youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/g)) {
      youtubeIds.add(m[1]);
    }
    // youtube.com/watch?v=
    for (const m of bodyHtml.matchAll(/youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/g)) {
      youtubeIds.add(m[1]);
    }
    // youtu.be/ short links
    for (const m of bodyHtml.matchAll(/youtu\.be\/([a-zA-Z0-9_-]{11})/g)) {
      youtubeIds.add(m[1]);
    }
    // Custom placeholder text: "id XXXXXXXXXXX will display here"
    for (const m of bodyHtml.matchAll(/id\s+([a-zA-Z0-9_-]{11})\s+will\s+display\s+here/gi)) {
      youtubeIds.add(m[1]);
    }
 
    const videoLinks = [...youtubeIds].map(id => `https://youtu.be/${id}`);
 
    // ── Convert HTML → Discord text ──────────────────────────────────────────
    // Remove iframe tags before stripping (they'd leave garbage text otherwise)
    let cleanHtml = bodyHtml.replace(/<iframe[\s\S]*?<\/iframe>/gi, '');
 
    const bodyText = cleanHtml
      .replace(/<h[2-6][^>]*>([\s\S]*?)<\/h[2-6]>/gi, '\n\n**$1**\n')
      .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi,          '\n• $1')
      .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi,            '\n$1\n')
      .replace(/<br\s*\/?>/gi,                          '\n')
      .replace(/<[^>]+>/g,                              '')
      .replace(/&amp;/g,    '&')
      .replace(/&lt;/g,     '<')
      .replace(/&gt;/g,     '>')
      .replace(/&nbsp;/g,   ' ')
      .replace(/&#39;/g,    "'")
      .replace(/&quot;/g,   '"')
      .replace(/&ldquo;/g,  '\u201c')
      .replace(/&rdquo;/g,  '\u201d')
      .replace(/&lsquo;/g,  '\u2018')
      .replace(/&rsquo;/g,  '\u2019')
      .replace(/&mdash;/g,  '\u2014')
      .replace(/&ndash;/g,  '\u2013')
      .replace(/&frac12;/g, '\u00bd')
      // Remove the placeholder text lines for videos since we handle them separately
      .replace(/\[The YouTube video with id [^\]]+\]/gi, '')
      .replace(/\n{3,}/g,   '\n\n')
      .trim();
 
    if (bodyText.length < 100) {
      logger.warn('Stripped body too short', { articleSlug, length: bodyText.length });
      return null;
    }
 
    const text = { title, author: null, date: null, body: bodyText, images, videoLinks, url };
    _articleCache.set(articleSlug, { text, fetchedAt: Date.now() });
    logger.info('Fetched article', { articleSlug, bodyLength: bodyText.length, images: images.length, videos: videoLinks.length });
    return text;
  } catch (err) {
    logger.error('fetchArticleContent failed:', { articleSlug, error: err.message });
    return null;
  }
}

// ── Duplicate interaction guard ───────────────────────────────────────────────
const handledInteractions = new Map();
setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [id, timestamp] of handledInteractions.entries()) {
    if (timestamp < cutoff) handledInteractions.delete(id);
  }
}, 10 * 60 * 1000);

// ── Shared helpers ────────────────────────────────────────────────────────────

async function sendChunks(interaction, content) {
  const chunks = splitMessage(content);
  if (chunks.length === 0) {
    await interaction
      .editReply('I could not generate a response. Please try again.')
      .catch((err) => logger.error('Edit reply failed:', err.message));
    return;
  }
  await interaction
    .editReply(chunks[0])
    .catch((err) => logger.error('Edit reply failed:', err.message));
  for (let i = 1; i < chunks.length; i++) {
    await interaction
      .followUp({ content: chunks[i] })
      .catch((err) => logger.error('Follow-up failed:', err.message));
  }
}

async function runAdvisor(userId, username, question) {
  const shortTermHistory = await getShortTermHistory(userId);
  const { tables, keywords } = await getRouterDecision(shortTermHistory, question);

  logger.info('Router decision applied', { userId, tables, keywords });

  const [{ memories, embedding }] = await Promise.all([
    tables.includes('community_memory')
      ? searchLongTermMemories(keywords)
      : Promise.resolve({ memories: [], embedding: null }),
    // TODO: add searchResources, searchTutoring, searchHours calls here
    // as learningCentersClient.js is built out
  ]);

  const ragContext = memories.length > 0
    ? memories.map((m) => {
        const name = m.metadata?.username || `user ID ${m.user_id}`;
        return `Discord user "@${name}" previously said: "${m.content}"`;
      }).join('\n')
    : null;

  const messages = [...shortTermHistory, { role: 'user', content: question }];

  const { content } = await getResponse(messages, {
    // tutoringContext, resourceContext, hoursContext — uncomment as built
    keywords
  });

  saveMemoryAsync(userId, username, question, content, embedding);
  return content;
}

// ── Autocomplete ──────────────────────────────────────────────────────────────
// Called before isChatInputCommand() check — must stay first in handleInteraction.

async function handleAutocomplete(interaction) {
  const { commandName } = interaction;
  const focused = interaction.options.getFocused(true);

  if (commandName === 'resources' && focused.name === 'article') {
    const category = interaction.options.getString('category') || '';
    const catalog = RESOURCE_CATALOG[category];

    if (!catalog) {
      // No category selected yet — show nothing or a prompt
      await interaction.respond([]).catch(() => {});
      return;
    }

    const query = focused.value.toLowerCase();
    const matches = catalog.articles
      .filter((a) => !query || a.name.toLowerCase().includes(query))
      .slice(0, 25)
      .map((a) => ({ name: a.name, value: a.value }));

    await interaction.respond(matches).catch(() => {});
    return;
  }

  await interaction.respond([]).catch(() => {});
}

function buildHoursTable(hoursObj) {
  return hoursObj.rows
    .map(r => `\`${r.day.padEnd(20)}\` ${r.open} – ${r.close}`)
    .join('\n');
}

// ── /hours handler ────────────────────────────────────────────────────────────
 
async function handleHours(interaction, userId) {
  const campus = interaction.options.getString('campus'); // null = show all
 
  // ── Single campus view ────────────────────────────────────────────────────
  if (campus) {
    const c = CAMPUS_DATA[campus];
    if (!c) {
      await interaction.editReply('Unknown campus. Please choose from the dropdown.')
        .catch(() => {});
      return;
    }
 
    const embed = {
      color: 0xCC0033,
      title: `📍 ${c.name}`,
      url: c.mapsUrl,
      fields: [
        {
          name: '🏛️ Location',
          value: `${c.building}\n${c.address}\n📞 ${c.phone}`,
          inline: false
        },
        {
          name: '🕐 Fall & Spring Hours',
          value: buildHoursTable(HOURS_DATA.fall_spring) +
                 `\n*${HOURS_DATA.fall_spring.note}*`,
          inline: false
        },
        {
          name: '☀️ Summer Hours',
          value: buildHoursTable(HOURS_DATA.summer) +
                 `\n*${HOURS_DATA.summer.note}*`,
          inline: false
        },
        {
          name: '🚪 Active Learning Spaces',
          value: c.rooms.map(r => `• ${r}`).join('\n'),
          inline: false
        },
        {
          name: '📅 Reserve a Room',
          value: 'Courses can reserve spaces via [Academic Scheduling](https://scheduling.rutgers.edu/). All others: [contact the Learning Centers](https://rutgers.ca1.qualtrics.com/jfe/form/SV_8Bw81uwvDsB2c7Q).',
          inline: false
        }
      ],
      footer: { text: 'Rutgers Learning Centers · learningcenters.rutgers.edu' }
    };
 
    await interaction.editReply({ embeds: [embed] }).catch(() => {});
    logger.info('Handled /hours', { userId, campus });
    return;
  }
 
  // ── All campuses overview ─────────────────────────────────────────────────
  const campusFields = Object.values(CAMPUS_DATA).map(c => ({
    name: `📍 ${c.name}`,
    value: `${c.building}\n${c.address}\n📞 ${c.phone}\n[View on map](${c.mapsUrl})`,
    inline: true
  }));
 
  const embed = {
    color: 0xCC0033,
    title: '🕐 Rutgers Learning Centers — Locations & Hours',
    description: 'Online services are often available for extended hours during evenings, weekends, and breaks when physical centers are closed.',
    fields: [
      ...campusFields,
      // spacer so the next two full-width fields aren't awkwardly beside an inline
      { name: '\u200b', value: '\u200b', inline: false },
      {
        name: '📅 Fall & Spring Semesters',
        value: buildHoursTable(HOURS_DATA.fall_spring) +
               `\n*${HOURS_DATA.fall_spring.note}*`,
        inline: false
      },
      {
        name: '☀️ Summer Session',
        value: buildHoursTable(HOURS_DATA.summer) +
               `\n*${HOURS_DATA.summer.note}*`,
        inline: false
      },
      {
        name: '💡 Tip',
        value: 'Use `/hours campus:Busch` (or any campus) to see room details and active learning spaces.',
        inline: false
      }
    ],
    footer: { text: 'Rutgers Learning Centers · learningcenters.rutgers.edu' }
  };
 
  await interaction.editReply({ embeds: [embed] }).catch(() => {});
  logger.info('Handled /hours', { userId, campus: 'all' });
}

// ── /tutor handler ────────────────────────────────────────────────────────────
// subject → free-text, matched against TUTORING_SERVICES keywords to pick the
//           right service type (writing / coaching / study groups / grad / peer)
// campus  → optional, only used to surface that campus's Learning Center info
//           (contact + location), since real seat availability lives in Penji
//
// We never claim "yes, X is tutored at Y campus right now" — actual course
// coverage changes every semester and only lives in Penji. Instead this
// explains the matching service and sends the student to book it.

async function handleTutor(interaction, userId) {
  const subject = interaction.options.getString('subject');
  const campus = interaction.options.getString('campus'); // optional
  const subjectDisplay = subject.length > 100 ? subject.slice(0, 97) + '...' : subject;

  const svc = matchTutoringService(subject);
  const c = campus ? CAMPUS_DATA[campus] : null;

  const embed = {
    color: 0xCC0033,
    title: `${svc.label} — "${subject}"`,
    url: svc.bookUrl,
    fields: [
      {
        name: '📋 What this service covers',
        value: svc.description,
        inline: false
      },
      {
        name: '🗓️ Format',
        value: svc.formats,
        inline: false
      },
      {
        name: '✅ Eligibility',
        value: svc.eligibility,
        inline: false
      },
      {
        name: '📲 Book it',
        value: svc.key === 'cs_lounge'
          ? `Drop by the CSL directly — no Penji booking needed. More info: ${svc.bookUrl}`
          : `Actual tutor availability by course changes each semester and is only listed in [Penji](${PENJI_URL}) — search "${subject}" there to see current openings.\nMore info: ${svc.bookUrl}`,
        inline: false
      }
    ],
    footer: { text: 'Rutgers Learning Centers · learningcenters.rutgers.edu' }
  };

  if (c) {
    embed.fields.push({
      name: `📍 ${c.name}`,
      value: `${c.building}\n${c.address}\n📞 ${c.phone}\n[View on map](${c.mapsUrl})`,
      inline: false
    });
  } else {
    embed.fields.push({
      name: '📍 Campuses',
      value: 'Available across Busch, College Ave, Cook/Douglass, and Livingston. Use `/tutor subject campus:` to see one campus\'s contact info.',
      inline: false
    });
  }

  await interaction.editReply({ embeds: [embed] }).catch((err) => logger.error('Edit reply failed:', err.message));
  logger.info('Handled /tutor', { userId, subject, campus: campus || 'any', matchedService: svc.key });
}

// ── /resources ────────────────────────────────────────────────────────────────
// category → static dropdown (9 choices)
// article  → autocomplete filtered by selected category
//
// Flow:
//   1. User picks a category from the dropdown
//   2. User types in the article field — autocomplete shows matching articles
//   3. Handler fetches the article page, extracts content, and sends an embed
//   4. If no article selected, shows the list of articles in that category

async function handleResources(interaction, userId) {
  const category = interaction.options.getString('category');
  const articleSlug = interaction.options.getString('article');
  if (articleSlug) {
    _articleCache.delete(articleSlug);
  }

  // No category — show all categories as a menu
  if (!category) {
    const lines = Object.entries(RESOURCE_CATALOG).map(([slug, cat]) =>
      `${cat.label} — \`/resources category:${cat.label.replace(/[^\w\s]/g, '').trim()}\``
    );
    await interaction.editReply(
      `**📖 Rutgers Learning Center Resources**\n\nChoose a category:\n\n${lines.join('\n')}\n\n` +
      `Tip: Use \`/resources\` and pick a category from the dropdown, then select an article.`
    ).catch((err) => logger.error('Edit reply failed:', err.message));
    return;
  }

  const catalog = RESOURCE_CATALOG[category];

  // Category selected but no article — show article list for that category
  if (!articleSlug) {
    const lines = catalog.articles.map((a, i) => `${i + 1}. ${a.name}`);
    await interaction.editReply(
      `${catalog.label}\n\n` +
      `**Articles in this category:**\n${lines.join('\n')}\n\n` +
      `Use \`/resources\` → pick **${catalog.label}** → then select an article from the dropdown.`
    ).catch((err) => logger.error('Edit reply failed:', err.message));
    return;
  }

  // Both category and article selected — fetch and display the article
  const articleMeta = catalog.articles.find((a) => a.value === articleSlug);
  const articleName = articleMeta?.name || articleSlug.replace(/-/g, ' ');

  const articleData = await fetchArticleContent(articleSlug);

  if (!articleData) {
    const url = `https://learningcenters.rutgers.edu/resources/${articleSlug}`;
    await interaction.editReply(
      `⚠️ Couldn't load **${articleName}** right now.\n\nRead it directly: ${url}`
    ).catch((err) => logger.error('Edit reply failed:', err.message));
    return;
  }

  const { title, author, date, body, images, videoLinks, url } = articleData;
 
    const metaLine = [
      author ? `By ${author}` : null,
      date   ? date           : null,
    ].filter(Boolean).join(' · ');
 
    const embed = {
      color: 0xCC0033, // Rutgers red
      title: title || articleName,
      url,
      description: metaLine || undefined,
      fields: [],
      footer: { text: 'Rutgers Learning Centers · learningcenters.rutgers.edu' }
    };
 
    // Attach the first image as the embed image (shows large below the text)
    if (images && images.length > 0) {
      embed.image = { url: images[0] };
    }
 
    // Chunk body into embed fields (max 1024 chars each, max 25 fields)
    const sections = body.split(/\n{2,}/);
    let currentField = '';
 
    for (const section of sections) {
      if ((currentField + '\n\n' + section).length > 1020) {
        if (currentField.trim()) {
          embed.fields.push({ name: '\u200b', value: currentField.trim(), inline: false });
        }
        currentField = section;
      } else {
        currentField = currentField ? currentField + '\n\n' + section : section;
      }
      if (embed.fields.length >= 23) break; // leave room for video + read more fields
    }
 
    if (currentField.trim() && embed.fields.length < 24) {
      embed.fields.push({ name: '\u200b', value: currentField.trim(), inline: false });
    }
 
    // Add YouTube video links as a field (Discord will auto-preview the first one)
    if (videoLinks && videoLinks.length > 0) {
      embed.fields.push({
        name: '🎬 Video',
        value: videoLinks.join('\n'),
        inline: false
      });
    }
 
    // Read more link
    embed.fields.push({ name: '🔗 Read more', value: url, inline: false });
 
    await interaction.editReply({ embeds: [embed] })
      .catch((err) => logger.error('Edit reply failed:', err.message));
 
    logger.info('Handled /resources', { userId, category, articleSlug });
}

// ── /ask ──────────────────────────────────────────────────────────────────────

async function handleAsk(interaction, userId, username) {
  const question = interaction.options.getString('question');
  if (!question) {
    await interaction.reply({ content: 'Please provide a question.', ephemeral: true })
      .catch((err) => logger.error('Reply failed:', err.message));
    return;
  }
  const content = await runAdvisor(userId, username, question);
  await sendChunks(interaction, content);
  logger.info('Handled /ask', { userId, username, questionLength: question.length });
}

// ── /help ─────────────────────────────────────────────────────────────────────

async function handleHelp(interaction) {
  const helpText = [
    '**📚 Rutgers Learning Centers — Commands**',
    '',
    '`/tutor <subject> [campus]` — Find tutoring for a subject and see how to book it.',
    '   Type a subject (e.g. Calculus, Writing, Stats) and optionally pick a campus.',
    '',
    '`/resources [category] [article]` — Browse study tips and academic resources by topic.',
    '   Pick a category (e.g. Ace Your Exams, Study Smarter) then select a specific article.',
    '',
    '`/hours [campus]` — View hours of operation for Learning Centers.',
    '   Pick a campus (e.g. Busch, Livingston) then select a specific location.',
    '',
    '`/ask <question>` — Ask anything about Rutgers academic support, tutoring, or study strategies.',
    '',
    '`/help` — Show this message.',
    '',
    'All Learning Center services are **free** for Rutgers undergrads.',
    'More info: <https://learningcenters.rutgers.edu>',
  ].join('\n');

  await interaction.editReply(helpText)
    .catch((err) => logger.error('Help reply failed:', err.message));

  logger.info('Handled /help');
}

// ── Main dispatcher ───────────────────────────────────────────────────────────

async function handleInteraction(interaction) {
  // Autocomplete must be checked BEFORE isChatInputCommand()
  if (interaction.isAutocomplete()) {
    await handleAutocomplete(interaction);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName } = interaction;
  const validCommands = ['resources', 'ask', 'help', 'hours', 'tutor'];
  if (!validCommands.includes(commandName)) return;

  const userId = interaction.user.id;
  const username = interaction.user.username;

  logger.info('Interaction received', { userId, command: commandName, id: interaction.id });

  if (handledInteractions.has(interaction.id)) {
    logger.warn('Duplicate interaction skipped', { id: interaction.id });
    return;
  }
  handledInteractions.set(interaction.id, Date.now());

  if (isRateLimited(userId)) {
    const remaining = getRemainingSeconds(userId);
    await interaction.reply({
      content: `Please wait ${remaining} second(s) before using another command.`,
      ephemeral: true
    }).catch((err) => logger.error('Reply failed:', err.message));
    return;
  }
  recordRequest(userId);

  try {
    await interaction.deferReply();
  } catch (err) {
    logger.error('Defer failed (interaction expired or already handled):', err.message);
    return;
  }

  try {
    if (commandName === 'resources') await handleResources(interaction, userId, username);
    if (commandName === 'ask')       await handleAsk(interaction, userId, username);
    if (commandName === 'help')      await handleHelp(interaction);
    if (commandName === 'hours')     await handleHours(interaction, userId);
    if (commandName === 'tutor')     await handleTutor(interaction, userId);
  } catch (err) {
    logger.error('Interaction handler error:', err.message);
    await interaction
      .editReply('Sorry, something went wrong. Please try again later.')
      .catch((editErr) => logger.error('Fallback edit failed:', editErr.message));
  }
}

module.exports = { handleInteraction };