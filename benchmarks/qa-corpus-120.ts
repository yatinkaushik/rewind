import { EXPANDED_MULTILINGUAL_CORPUS } from './multilingual-corpus';
import type { PageCategory } from '../src/types/domain';

export interface QaCorpusDoc {
  id: string;
  url: string;
  domain: string;
  title: string;
  text: string;
  category: PageCategory;
  daysAgo: number;
  visitCount?: number;
}

export interface QaEvalQuery {
  id: string;
  query: string;
  relevantIds: string[];
  languageBucket: 'english' | 'hindi' | 'hinglish' | 'mixed_translit';
  kind:
    | 'exact_title'
    | 'exact_phrase'
    | 'paraphrase'
    | 'entity'
    | 'conceptual'
    | 'typo'
    | 'long_nl'
    | 'short'
    | 'numbers_names'
    | 'hindi'
    | 'hinglish'
    | 'domain_filter'
    | 'date_filter'
    | 'zero_result';
  split: 'primary' | 'held_out';
}

const QA_EXTRA_DOCS: QaCorpusDoc[] = [
  // --- Programming & Python (incl. multi-paragraph article with References section) ---
  {
    id: 'qa_python_wiki',
    url: 'https://encyclopedia.example.org/wiki/Python_(programming_language)',
    domain: 'encyclopedia.example.org',
    title: 'Python (programming language) — Encyclopedia',
    text: [
      'Python is a high-level, general-purpose programming language. Its design philosophy emphasizes code readability with the use of significant indentation.',
      'History and Leadership: Guido van Rossum began working on Python in the late 1980s as a successor to the ABC language and first released it in 1991. He served as the Benevolent Dictator For Life (BDFL) until July 2018, when he stepped down as Python leader following protracted controversy and burnout over PEP 572 (the assignment expression walrus operator) governance discussions, transferring leadership to a five-member Steering Council.',
      'Typing and Runtime: Python is dynamically type-checked and garbage-collected. It supports structured, object-oriented, and functional programming paradigms.',
      'References: ^ van Rossum, Guido (2009). "A Brief Timeline of Python". ^ PEP 572 — Assignment Expressions. Python Software Foundation. ISBN 978-1491957660. ^ Retrieved 2025-11-10.',
    ].join('\n\n'),
    category: 'reference',
    daysAgo: 9,
    visitCount: 2,
  },
  {
    id: 'qa_python_distractor_snake',
    url: 'https://wildlife.example.org/ball-python-care',
    domain: 'wildlife.example.org',
    title: 'Ball Python Terrarium Humidity and Diet Guide',
    text: 'Ball pythons are non-venomous constrictors native to sub-Saharan Africa requiring 60 percent humidity and rodent meals every two weeks.',
    category: 'article',
    daysAgo: 1,
    visitCount: 5,
  },

  // --- Science & Black Holes ---
  {
    id: 'qa_black_holes_wiki',
    url: 'https://encyclopedia.example.org/wiki/Black_hole',
    domain: 'encyclopedia.example.org',
    title: 'Black hole — Astrophysics Reference',
    text: [
      'A black hole is a region of spacetime where gravity is so strong that nothing, including light and other electromagnetic waves, has enough energy to escape once it crosses the event horizon.',
      'Einstein and Relativity: In 1915, Albert Einstein developed the theory of general relativity, showing that gravity influences the path of light. Months later, Karl Schwarzschild found an exact solution to Einstein field equations describing the gravitational field of a point mass, predicting the Schwarzschild radius.',
      'Although Einstein originally doubted in a 1939 paper that black holes could form from collapsing stars in nature, his general relativity equations directly laid the mathematical foundation for black hole physics, Hawking radiation, and gravitational wave detections by LIGO.',
      'Bibliography & External Links: ^ Schwarzschild, K. (1916). Sitzungsberichte. ^ Einstein, A. (1939). Annals of Mathematics. ISBN 978-0691085494. doi:10.1098/rspa.1974.',
    ].join('\n\n'),
    category: 'reference',
    daysAgo: 6,
    visitCount: 1,
  },
  {
    id: 'qa_optics_distractor',
    url: 'https://photography.example.org/low-light-lenses',
    domain: 'photography.example.org',
    title: 'Low-Light Night Photography Camera Lenses',
    text: 'Fast f/1.4 prime lenses capture extra light in dark night scenes without noisy high ISO exposure settings.',
    category: 'blog',
    daysAgo: 0,
    visitCount: 8,
  },

  // --- Bengaluru & Tech Hubs ---
  {
    id: 'qa_bengaluru_tech',
    url: 'https://encyclopedia.example.org/wiki/Bengaluru',
    domain: 'encyclopedia.example.org',
    title: 'Bengaluru — Technology Hub of India',
    text: [
      'Bengaluru (formerly Bangalore) is the capital city of Karnataka and is widely known as the Silicon Valley of India due to its concentration of software exporters, global R&D centers, semiconductor firms, and venture-backed startups.',
      'Why Bengaluru became a tech hub: Public-sector engineering institutions established after independence—such as IISc, HAL, ISRO, BEL, and ITI—created a deep aerospace and electronics talent pool. Software Technology Parks in Electronics City, Whitefield ITPL, and Outer Ring Road later attracted Infosys, Wipro, and multinational cloud engineering centers.',
      'References: ^ Karnataka IT Policy Report (2024). ^ Census Municipal Data. ISBN 978-0195682112.',
    ].join('\n\n'),
    category: 'reference',
    daysAgo: 8,
    visitCount: 1,
  },

  // --- AI & Machine Learning ---
  {
    id: 'qa_ml_vs_trad',
    url: 'https://cs-notes.example.edu/machine-learning-fundamentals',
    domain: 'cs-notes.example.edu',
    title: 'Machine Learning vs Traditional Rule-Based Programming',
    text: [
      'Machine learning (ML) is a subfield of artificial intelligence focused on algorithms that learn patterns from training data to make predictions or decisions without being explicitly programmed with hard-coded rules for every scenario.',
      'Key Difference from Traditional Programming: In traditional software programming, engineers write explicit if-else rules and data enters to produce deterministic outputs. In machine learning, paired historical data and expected outputs are supplied to a learning algorithm, which optimizes statistical weights to infer a generalizable model.',
      'Trade-offs: Traditional code offers predictable auditability for well-defined logic, whereas ML excels at messy perception, natural language, and ranking problems where explicit rules fail.',
    ].join('\n\n'),
    category: 'article',
    daysAgo: 5,
    visitCount: 2,
  },

  // --- Cricket & CricArena ---
  {
    id: 'qa_cricarena_game',
    url: 'https://gaming.example.in/cricarena-ipl-auction-guide',
    domain: 'gaming.example.in',
    title: 'CricArena — Live Multiplayer IPL Auction Strategy Game',
    text: [
      'CricArena is an online multiplayer fantasy cricket platform centered around a real-time mock IPL player auction simulator.',
      'How the IPL auction game works: Each participant joins a virtual auction room with a 100 crore INR purse cap, bids live in timed rounds for batters, fast bowlers, spinners, and overseas all-rounders, manages a maximum of 25 squad slots, and earns leaderboard points based on squad balance and real tournament match statistics.',
    ].join('\n\n'),
    category: 'general',
    daysAgo: 3,
    visitCount: 1,
  },
  {
    id: 'qa_cricket_jersey18',
    url: 'https://sports.example.in/india-jersey-numbers-profile',
    domain: 'sports.example.in',
    title: 'Virat Kohli — Career Milestones & Jersey Number 18',
    text: 'Virat Kohli is an Indian international cricketer and former national captain famous for wearing the number 18 jersey in ODIs, T20Is, and IPL matches, holding over 50 ODI centuries.',
    category: 'article',
    daysAgo: 7,
    visitCount: 1,
  },
  {
    id: 'qa_cricket_distractor_stadium',
    url: 'https://sports.example.in/chinnaswamy-stadium-tickets',
    domain: 'sports.example.in',
    title: 'M. Chinnaswamy Stadium Bengaluru Seating & Match Day Guide',
    text: 'Stadium gates in Bengaluru open two hours before T20 cricket toss; metro access via Cubbon Park station avoids traffic.',
    category: 'general',
    daysAgo: 0,
    visitCount: 9,
  },
  {
    id: 'qa_hi_ml_article',
    url: 'https://hindi-ai.example.in/machine-learning-kya-hai',
    domain: 'hindi-ai.example.in',
    title: 'मशीन लर्निंग (Machine Learning) क्या है और यह कैसे काम करती है',
    text: 'मशीन लर्निंग एक ऐसी तकनीक है जिसमें कंप्यूटर बिना हर नियम लिखे पुराने डेटा से पैटर्न सीखकर भविष्यवाणी करता है। पारंपरिक प्रोग्रामिंग में डेवलपर नियम लिखता है।',
    category: 'article',
    daysAgo: 2,
    visitCount: 1,
  },
  {
    id: 'qa_hinglish_bengaluru_pg',
    url: 'https://techblog.example.in/bengaluru-startup-culture-hinglish',
    domain: 'techblog.example.in',
    title: 'Bengaluru Startups aur Software Jobs Guide (Hinglish)',
    text: 'Bengaluru mein software engineering aur AI startups sabse zyada hain. HSR Layout, Koramangala aur Whitefield mein tech companies ke offices aur cafes milte hain.',
    category: 'blog',
    daysAgo: 4,
    visitCount: 1,
  },
  {
    id: 'qa_hi_cricket',
    url: 'https://hindi-sports.example.in/indian-cricket-world-cup',
    domain: 'hindi-sports.example.in',
    title: 'भारतीय क्रिकेट टीम और वनडे विश्व कप इतिहास',
    text: 'भारतीय क्रिकेट टीम ने 1983 और 2011 में वनडे विश्व कप जीता। विराट कोहली (जर्सी नंबर 18) और रोहित शर्मा आधुनिक दौर के प्रमुख बल्लेबाज रहे हैं।',
    category: 'article',
    daysAgo: 4,
    visitCount: 1,
  },
  {
    id: 'qa_software_architecture_docs',
    url: 'https://arch.example.org/docs/outbox-pattern-idempotency',
    domain: 'arch.example.org',
    title: 'Transactional Outbox Pattern & Idempotent Consumers',
    text: 'Use the transactional outbox table alongside database writes so domain events are published reliably at-least-once and deduplicated by idempotency keys downstream.',
    category: 'documentation',
    daysAgo: 11,
    visitCount: 1,
  },
];

export const QA_120_CORPUS: QaCorpusDoc[] = [
  ...EXPANDED_MULTILINGUAL_CORPUS.map((d) => ({
    ...d,
    visitCount: 1,
  })),
  ...QA_EXTRA_DOCS,
];

export const QA_EVAL_QUERIES: QaEvalQuery[] = [
  // English — exact title, exact phrase, paraphrase, entity, conceptual, typo, long, short, numbers/names (32)
  { id: 'q01', query: 'Python (programming language)', relevantIds: ['qa_python_wiki'], languageBucket: 'english', kind: 'exact_title', split: 'primary' },
  { id: 'q02', query: '"assignment expression walrus operator"', relevantIds: ['qa_python_wiki'], languageBucket: 'english', kind: 'exact_phrase', split: 'primary' },
  { id: 'q03', query: 'Indian batsman with number 18 jersey', relevantIds: ['qa_cricket_jersey18', 'qa_hi_cricket'], languageBucket: 'english', kind: 'numbers_names', split: 'primary' },
  { id: 'q04', query: 'Programming language created by Guido van Rossum', relevantIds: ['qa_python_wiki'], languageBucket: 'english', kind: 'entity', split: 'primary' },
  { id: 'q05', query: 'Silicon Valley of India', relevantIds: ['qa_bengaluru_tech'], languageBucket: 'english', kind: 'paraphrase', split: 'primary' },
  { id: 'q06', query: 'Region of space where even light cannot escape', relevantIds: ['qa_black_holes_wiki'], languageBucket: 'english', kind: 'conceptual', split: 'primary' },
  { id: 'q07', query: 'Algorithms that learn from data', relevantIds: ['qa_ml_vs_trad'], languageBucket: 'english', kind: 'conceptual', split: 'primary' },
  { id: 'q08', query: 'CricArena IPL auction game rules 100 crore purse', relevantIds: ['qa_cricarena_game'], languageBucket: 'english', kind: 'numbers_names', split: 'primary' },
  { id: 'q09', query: 'Albert Einstein general relativity Schwarzschild radius black holes', relevantIds: ['qa_black_holes_wiki'], languageBucket: 'english', kind: 'long_nl', split: 'primary' },
  { id: 'q10', query: 'Kubernets CNI networkng', relevantIds: ['doc_k8s_net'], languageBucket: 'english', kind: 'typo', split: 'primary' },
  { id: 'q11', query: 'autovacuum', relevantIds: ['doc_pg_vacuum'], languageBucket: 'english', kind: 'short', split: 'primary' },
  { id: 'q12', query: 'black denim jacket under 2000 rupees', relevantIds: ['prod_black_jacket_1799'], languageBucket: 'english', kind: 'numbers_names', split: 'primary' },
  { id: 'q13', query: 'internship offering 50000 stipend', relevantIds: ['job_intern_50k'], languageBucket: 'english', kind: 'numbers_names', split: 'primary' },
  { id: 'q14', query: 'how transactional outbox guarantees event delivery with idempotency keys', relevantIds: ['qa_software_architecture_docs'], languageBucket: 'english', kind: 'long_nl', split: 'primary' },
  { id: 'q15', query: 'recover unused disk space by compacting virtual hard drives', relevantIds: ['edu_vhd_compact'], languageBucket: 'english', kind: 'paraphrase', split: 'primary' },
  { id: 'q16', query: 'entry-level software hiring for college graduates', relevantIds: ['job_fresher_swe'], languageBucket: 'english', kind: 'paraphrase', split: 'primary' },
  { id: 'q17', query: 'inexpensive rental apartment within walking distance of office', relevantIds: ['rent_office_commute_room', 'rent_koramangala_1bhk'], languageBucket: 'english', kind: 'paraphrase', split: 'primary' },
  { id: 'q18', query: 'site:kubernetes.io ingress TLS termination', relevantIds: ['doc_k8s_ingress'], languageBucket: 'english', kind: 'domain_filter', split: 'primary' },
  { id: 'q19', query: 'yesterday asyncio TaskGroup', relevantIds: ['doc_py_asyncio'], languageBucket: 'english', kind: 'date_filter', split: 'primary' },
  { id: 'q20', query: 'Docker container volume overlay2 storage', relevantIds: ['doc_docker_storage'], languageBucket: 'english', kind: 'exact_phrase', split: 'primary' },

  // Held-out English (12)
  { id: 'q21', query: 'why did the creator of Python step down after PEP 572', relevantIds: ['qa_python_wiki'], languageBucket: 'english', kind: 'long_nl', split: 'held_out' },
  { id: 'q22', query: 'difference between rule-based code and learning weights from examples', relevantIds: ['qa_ml_vs_trad'], languageBucket: 'english', kind: 'conceptual', split: 'held_out' },
  { id: 'q23', query: 'which Indian city grew from IISc ISRO HAL electronics into software parks', relevantIds: ['qa_bengaluru_tech'], languageBucket: 'english', kind: 'long_nl', split: 'held_out' },
  { id: 'q24', query: 'multiplayer virtual cricket bidding game with 25 squad players', relevantIds: ['qa_cricarena_game'], languageBucket: 'english', kind: 'numbers_names', split: 'held_out' },
  { id: 'q25', query: 'quantized 8 bit vector dot product compression', relevantIds: ['edu_quantization_int8'], languageBucket: 'english', kind: 'paraphrase', split: 'held_out' },
  { id: 'q26', query: 'PostgrSQL BTree GIN indxes', relevantIds: ['doc_pg_index'], languageBucket: 'english', kind: 'typo', split: 'held_out' },
  { id: 'q27', query: 'event horizon electromagnetic radiation', relevantIds: ['qa_black_holes_wiki'], languageBucket: 'english', kind: 'conceptual', split: 'held_out' },
  { id: 'q28', query: 'tax saving investment limit Section 80C', relevantIds: ['gen_tax_80c'], languageBucket: 'english', kind: 'numbers_names', split: 'held_out' },
  { id: 'q29', query: 'offline model inference WebAssembly SIMD', relevantIds: ['blog_wasm_simd'], languageBucket: 'english', kind: 'entity', split: 'held_out' },
  { id: 'q30', query: 'HTTP/3 QUIC 0-RTT handshake', relevantIds: ['edu_http3_quic'], languageBucket: 'english', kind: 'entity', split: 'held_out' },
  { id: 'q31', query: 'site:arch.example.org outbox', relevantIds: ['qa_software_architecture_docs'], languageBucket: 'english', kind: 'domain_filter', split: 'held_out' },
  { id: 'q32', query: 'ISRO sun observation satellite Aditya', relevantIds: ['news_isro_orbit'], languageBucket: 'english', kind: 'entity', split: 'held_out' },

  // Hindi, Hinglish, Mixed Hindi-English & Transliteration (20: 12 primary + 8 held-out)
  { id: 'q33', query: 'कम कीमत वाले लैपटॉप', relevantIds: ['hi_doc_laptop_shopping', 'prod_budget_laptop_38k'], languageBucket: 'hindi', kind: 'hindi', split: 'primary' },
  { id: 'q34', query: 'मशीन लर्निंग और पारंपरिक प्रोग्रामिंग में अंतर', relevantIds: ['qa_hi_ml_article', 'qa_ml_vs_trad'], languageBucket: 'hindi', kind: 'hindi', split: 'primary' },
  { id: 'q35', query: 'जर्सी नंबर 18 वाले भारतीय बल्लेबाज', relevantIds: ['qa_hi_cricket', 'qa_cricket_jersey18'], languageBucket: 'hindi', kind: 'hindi', split: 'primary' },
  { id: 'q36', query: 'saste room jo office ke paas ho', relevantIds: ['rent_office_commute_room', 'hi_doc_rental_bengaluru'], languageBucket: 'hinglish', kind: 'hinglish', split: 'primary' },
  { id: 'q37', query: 'Bengaluru mein startups aur software jobs', relevantIds: ['qa_hinglish_bengaluru_pg', 'qa_bengaluru_tech'], languageBucket: 'hinglish', kind: 'hinglish', split: 'primary' },
  { id: 'q38', query: 'kal wali python documentation', relevantIds: ['doc_py_asyncio', 'hi_doc_python_hindi'], languageBucket: 'hinglish', kind: 'hinglish', split: 'primary' },
  { id: 'q39', query: 'database indexing ka article', relevantIds: ['doc_pg_index', 'hi_doc_database_index'], languageBucket: 'hinglish', kind: 'hinglish', split: 'primary' },
  { id: 'q40', query: 'Kubernetes Pod IP aur CNI setup Hinglish', relevantIds: ['hinglish_doc_k8s', 'doc_k8s_net'], languageBucket: 'mixed_translit', kind: 'hinglish', split: 'primary' },
  { id: 'q41', query: 'पॉवरफुल पायथन asyncio कॉनकरेंट कार्य', relevantIds: ['hi_doc_python_hindi', 'doc_py_asyncio'], languageBucket: 'mixed_translit', kind: 'hindi', split: 'primary' },
  { id: 'q42', query: 'बेंगलुरु मेट्रो के पास किराये का रूम', relevantIds: ['hi_doc_rental_bengaluru', 'rent_koramangala_1bhk'], languageBucket: 'hindi', kind: 'hindi', split: 'primary' },
  { id: 'q43', query: '45000 stipend wali software internship Pune', relevantIds: ['hi_doc_internship_priya'], languageBucket: 'mixed_translit', kind: 'hinglish', split: 'primary' },
  { id: 'q44', query: 'Manali volvo bus trip from Delhi', relevantIds: ['hi_doc_manali_travel', 'trv_manali_volvo'], languageBucket: 'hinglish', kind: 'hinglish', split: 'primary' },

  // Held-out Multilingual (8)
  { id: 'q45', query: 'बेंगलुरु को भारत की सिलिकॉन वैली क्यों कहा जाता है', relevantIds: ['qa_bengaluru_tech', 'qa_hinglish_bengaluru_pg'], languageBucket: 'hindi', kind: 'hindi', split: 'held_out' },
  { id: 'q46', query: 'कार्यालय के नजदीक सस्ता फ्लैट', relevantIds: ['rent_office_commute_room', 'hi_doc_rental_bengaluru'], languageBucket: 'hindi', kind: 'hindi', split: 'held_out' },
  { id: 'q47', query: 'data se seekhne wale algorithms', relevantIds: ['qa_hi_ml_article', 'qa_ml_vs_trad'], languageBucket: 'hinglish', kind: 'hinglish', split: 'held_out' },
  { id: 'q48', query: 'black hole aur Einstein relativity', relevantIds: ['qa_black_holes_wiki'], languageBucket: 'mixed_translit', kind: 'hinglish', split: 'held_out' },
  { id: 'q49', query: 'students ke liye 40k se kam laptop', relevantIds: ['hi_doc_laptop_shopping', 'prod_budget_laptop_38k'], languageBucket: 'mixed_translit', kind: 'hinglish', split: 'held_out' },
  { id: 'q50', query: 'PostgreSQL mein GIN aur B-Tree kaise kaam karta hai', relevantIds: ['hi_doc_database_index', 'doc_pg_index'], languageBucket: 'mixed_translit', kind: 'hinglish', split: 'held_out' },
  { id: 'q51', query: 'अंतरिक्ष यान सूर्य मिशन ISRO', relevantIds: ['news_isro_orbit'], languageBucket: 'hindi', kind: 'hindi', split: 'held_out' },
  { id: 'q52', query: 'kaali denim jacket 2000 se sasti', relevantIds: ['prod_black_jacket_1799'], languageBucket: 'hinglish', kind: 'hinglish', split: 'held_out' },

  // Zero-result / unrelated traps (4) — verify false positives stay near 0!
  { id: 'z01', query: 'baroque harpsichord fugue tuning manual 1722', relevantIds: [], languageBucket: 'english', kind: 'zero_result', split: 'held_out' },
  { id: 'z02', query: 'tokamak superconducting magnetic confinement fusion', relevantIds: [], languageBucket: 'english', kind: 'zero_result', split: 'held_out' },
  { id: 'z03', query: 'emperor penguin antarctic breeding census 1984', relevantIds: [], languageBucket: 'english', kind: 'zero_result', split: 'held_out' },
  { id: 'z04', query: 'zxqvbnm11223344qwerty', relevantIds: [], languageBucket: 'english', kind: 'zero_result', split: 'held_out' },
];
