import type {
  AdvisorEntry,
  FaqItem,
  LegalDoc,
  PipelineStage,
  ProjectItem,
  ServiceItem,
  TeamMember,
  TestimonialItem,
} from '../types';

export const CONTACT = {
  email: 'domainexpanders7@gmail.com',
  phoneDisplay: '+91 78988 32506',
  whatsappUrl: 'https://wa.me/917898832506',
  linkedinUrl: 'https://linkedin.com/company/domain-expanders',
  linkedinHandle: 'in/domain-expanders',
  githubUrl: 'https://github.com/domainexpanders',
  githubHandle: '@domainexpanders',
  xUrl: 'https://x.com/domainexpanders',
  instagramUrl: 'https://instagram.com/domainexpanders',
  hours: 'Monday – Saturday, 9:00 AM – 8:00 PM IST',
} as const;

export const WHATSAPP_BASE = CONTACT.whatsappUrl;

export const SERVICES: ServiceItem[] = [
  {
    id: 'marketing',
    number: '01',
    title: 'MARKETING SYSTEMS',
    badge: 'REVENUE ENGINE',
    tagline: 'Data-driven acquisition engines',
    description:
      'Algorithmic marketing systems engineered to acquire, convert, and retain high-value customers with mathematical precision.',
    metrics: '3.4x Average ROAS Multiplier',
    telemetry: 'ROAS OPTIMIZER • +340% ATTRIBUTED',
    capabilities: [
      'Programmatic SEO & Scaled Search Engines',
      'Google Shopping & Enterprise Meta Ad Engines',
      'B2B LinkedIn Funnel Automation',
      'High-Performance Short-Form Video & Content Pipelines',
      'Multi-Touch Attribution & Real-Time Analytics',
    ],
  },
  {
    id: 'ai',
    number: '02',
    title: 'ARTIFICIAL INTELLIGENCE',
    badge: 'MOST REQUESTED',
    tagline: 'Autonomous intelligence woven into business operations',
    description:
      'Custom AI systems, autonomous agent pods, and multi-modal neural pipelines that handle mission-critical cognitive tasks.',
    metrics: '85% Reduction in Manual Ops',
    telemetry: 'AGENT DECISION • CONFIDENCE 99.4%',
    capabilities: [
      'Custom LLM & Private Model Deployments',
      'Autonomous AI Agent Workflows & Tool Use',
      'Event-Driven Automation Pods',
      'Prepaid Token & Credit Metering Architectures',
      'Vector Memory, Embeddings & Semantic Search Pipelines',
    ],
  },
  {
    id: 'engineering',
    number: '03',
    title: 'ENGINEERING',
    badge: 'CORE INFRA',
    tagline: 'Resilient digital infrastructure built for scale',
    description:
      'Battle-hardened web and mobile platforms, distributed backends, and cloud microservices engineered for 10k+ concurrent spikes.',
    metrics: 'Sub-20ms Engine Latencies',
    telemetry: 'CLUSTER: 10K+ PEAK',
    capabilities: [
      'Full-Stack Web & Progressive Web Applications',
      'High-Performance Mobile Applications (iOS / Android)',
      'Mission-Control Administrative Dashboards',
      'Distributed Event Backends & Database Sharding',
      'DevOps, Kubernetes & Zero-Downtime CI/CD',
    ],
  },
  {
    id: 'saas',
    number: '04',
    title: 'SAAS PRODUCTS',
    badge: 'MULTI-TENANT',
    tagline: 'Commercial platforms engineered for global scale',
    description:
      'Turnkey multi-tenant software platforms equipped with billing, user role security, usage telemetry, and self-serve onboarding.',
    metrics: 'Instant Multi-Tenant Provisioning',
    telemetry: 'TENANT SEATS: 2,480 Active • ₹18.4L/mo',
    capabilities: [
      'Multi-Tenant Architecture with Tenant Isolation',
      'Subscription Billing & Global Payment Gateways',
      'Granular RBAC Permissions & Audit Trails',
      'Real-Time Analytics & User Telemetry',
      'White-Label Enterprise Customization',
    ],
  },
];

export const PROJECTS: ProjectItem[] = [
  {
    id: 'de-erp',
    number: '01',
    title: 'DE ERP Cloud',
    url: 'https://de-erp.domainexpanders.cloud',
    external: false,
    client: 'School & Institutional Network',
    category: 'ERP / Automation / Analytics',
    statShort: '15 Lakh+',
    statLabel: 'Records Processed',
    metrics: '15 Lakh+ Records Processed',
    description:
      'All-in-one cloud enterprise platform streamlining student academic records, fee reconciliation, dynamic library modules, and administrative RBAC scheduling.',
    tags: ['ERP', 'Multi-Tenant', 'Enterprise Cloud', 'RBAC'],
    linkText: 'Explore Platform Architecture',
    features: [
      'Accountant & Instant Fee Dashboard',
      'Dynamic Multi-Branch Library Module',
      'Real-Time Biometric & QR Attendance',
      'Granular Administrative Role Controls',
    ],
  },
  {
    id: 'publicspark',
    number: '02',
    title: 'PublicSpark',
    url: 'https://publicspark.in',
    external: true,
    client: 'Digital News & Regional Media (Madhya Pradesh)',
    category: 'News Portal / Digital Media / Publishing',
    statShort: 'LIVE',
    statLabel: 'publicspark.in',
    metrics: 'Live Production Portal (publicspark.in)',
    description:
      'Multi-language regional digital news and media portal delivering "आपके क्षेत्र की सबसे भरोसेमंद खबरें" (the most trusted news of your region). Built on WordPress, PublicSpark covers local administrative updates, public-interest and investigative reports (including EOW and land-related actions) across Madhya Pradesh regions such as Anuppur, Umaria, Maihar, Jaithari, and Bandhavgarh — alongside religion, festivals, and astrology coverage.',
    tags: ['News Portal', 'WordPress', 'Regional Media', 'Multi-Language', 'Publishing'],
    linkText: 'Visit PublicSpark Portal',
    features: [
      'Local & Regional News Coverage (Anuppur, Umaria, Maihar, Jaithari & Bandhavgarh)',
      'Investigative & Public-Interest Reporting (Administrative, Land & EOW Updates)',
      'Religion, Festivals & Astrology Section (Vrat Guides, Shubh Muhurat & Panchang)',
      'Confidential Corruption / Tip-Off Reporting Contact Channel',
    ],
  },
  {
    id: 'eventure',
    number: '03',
    title: 'Eventure Events',
    url: 'https://eventure.domainexpanders.cloud',
    external: false,
    client: 'Premier Event Infrastructure',
    category: 'Events / SaaS / High Concurrency',
    statShort: '10,000+',
    statLabel: 'Concurrent Bookings',
    metrics: '10,000+ Concurrent Ticket Bookings',
    description:
      'High-converting modern digital experience and booking infrastructure crafted to maximize ticket conversions and survive flash-sale traffic surges.',
    tags: ['High Traffic', 'Queue Engine', 'Fintech', 'Ticketing'],
    linkText: 'Inspect Production Case Study',
    features: [
      'Flash-Sale Concurrent Queueing',
      'Dynamic Seating & Pass Allocation',
      'Instant WhatsApp QR Ticket Dispatch',
      'Live Revenue & Attendance Radar',
    ],
  },
  {
    id: 'nb-homes',
    number: '04',
    title: 'NB Homes Enterprise',
    url: 'https://nb-homes.domainexpanders.cloud',
    external: false,
    client: 'Luxury Real Estate & Development',
    category: 'Real Estate / CRM / Automation',
    statShort: '₹45 Cr+',
    statLabel: 'Inventory Tracked',
    metrics: '₹45 Cr+ Inventory Tracked',
    description:
      'High-performance property discovery portal, virtual tour engine, and automated investor pipeline managing multi-crore asset inquiries with sub-second response times.',
    tags: ['Real Estate', 'CRM Engine', 'Lead Scoring', 'High Conversion'],
    linkText: 'Explore Real Estate Engine',
    features: [
      'Dynamic Architectural Property Showcases',
      'Automated WhatsApp Lead Routing',
      'Investor Portfolio & Yield Calculator',
      'Integrated Escrow & Booking Telemetry',
    ],
  },
];

export const PIPELINE_STAGES: PipelineStage[] = [
  {
    id: 'stage-discover',
    number: '01',
    code: 'PHASE_01_DISC',
    phase: 'DISCOVER',
    title: 'Understand Before We Build.',
    cmsTitle: 'DISCOVERY & ARCHITECTURE AUDIT',
    cmsDesc: 'Deconstructing bottlenecks, analyzing workloads, and defining scale topology.',
    description:
      'We audit the business, users, technical landscape and constraints before defining the system.',
    capabilities: ['BUSINESS AUDIT', 'TECHNICAL AUDIT', 'SYSTEM MAPPING', 'ROADMAP'],
    systemTag: 'INITIAL_DISCOVERY_AUDIT',
    coord: 'SYS.INIT // 28.61°N 77.18°E',
  },
  {
    id: 'stage-design',
    number: '02',
    code: 'PHASE_02_DSGN',
    phase: 'DESIGN',
    title: 'Architect the System.',
    cmsTitle: 'SYSTEM SPECIFICATION & MODELING',
    cmsDesc: 'Defining data schemas, API contracts, security rules, and real-time triggers.',
    description:
      'We translate requirements into resilient product, UX and technical architecture designed for scale.',
    capabilities: ['UX / UI SYSTEM', 'ARCHITECTURE', 'DATA MODEL', 'API DESIGN'],
    systemTag: 'RESILIENT_BLUEPRINT_SPEC',
    coord: 'SYS.ARCH // 12.97°N 77.59°E',
  },
  {
    id: 'stage-engineer',
    number: '03',
    code: 'PHASE_03_ENGN',
    phase: 'ENGINEER',
    title: 'Build for Reality.',
    cmsTitle: 'HIGH-VELOCITY ENGINEERING',
    cmsDesc: 'Rapid iterative development with automated CI/CD and continuous static analysis.',
    description:
      'We build the product with performance, security and reliability engineered into every layer.',
    capabilities: ['FRONTEND', 'BACKEND', 'AI SYSTEMS', 'INFRASTRUCTURE'],
    systemTag: 'DISTRIBUTED_CORE_DEPLOY',
    coord: 'SYS.CORE // 37.77°N 122.41°W',
  },
  {
    id: 'stage-scale',
    number: '04',
    code: 'PHASE_04_SCAL',
    phase: 'SCALE',
    title: 'Launch. Measure. Compound.',
    cmsTitle: 'DEPLOYS & AUTONOMOUS MONITORING',
    cmsDesc: 'Global edge deployment with live telemetry, automated load balancing, and failover.',
    description:
      'Production is only the beginning. We monitor, optimize and evolve the system as demand grows.',
    capabilities: ['DEPLOYMENT', 'OBSERVABILITY', 'OPTIMIZATION', 'CONTINUOUS ITERATION'],
    systemTag: 'TELEMETRY_AUTONOMOUS_SCALE',
    coord: 'SYS.OPS // 51.50°N 0.12°W',
  },
];

export const TEAM: TeamMember[] = [
  {
    id: 'team-harsh-vardhan-mishra',
    name: 'Harsh Vardhan Mishra',
    initials: 'HM',
    role: 'Director & CEO',
    email: 'harsh2018vardhanmishra@gmail.com',
  },
  {
    id: 'team-ankit-mishra',
    name: 'Ankit Mishra',
    initials: 'AM',
    role: 'MD',
    email: 'sm221925@gmail.com',
  },
  {
    id: 'team-adarsh-mishra',
    name: 'Adarsh Mishra',
    initials: 'AM',
    role: 'CMO — Domain Expanders',
    email: 'Adarshmishra210407@gmail.com',
  },
  {
    id: 'team-anshu-soni',
    name: 'Anshu Soni',
    initials: 'AS',
    role: 'CTO',
    email: 'anshulsoni3019@gmail.com',
  },
  {
    id: 'team-priyanshu-keshrwani',
    name: 'Priyanshu Keshrwani',
    initials: 'PK',
    role: 'Research & Development Team Lead',
    email: 'Priyanshukeshrwani70@gmail.com',
  },
  {
    id: 'team-aishwary-kumar',
    name: 'Aishwary Kumar',
    initials: 'AK',
    role: 'UI/UX Designer',
    email: 'aishwarykumar6306@gmail.com',
  },
  {
    id: 'team-ankur-mishra',
    name: 'Ankur Mishra',
    initials: 'AM',
    role: 'Marketing Head — NCR Branch',
    email: 'ankurmishra6989@gmail.com',
  },
  {
    id: 'team-raj-mishra',
    name: 'Raj Mishra',
    initials: 'RM',
    role: 'Marketing Head — Varanasi Branch, Graphic Designer & Social Media Handler',
    email: 'Rajmishraboyg@gmail.com',
  },
];

export const TESTIMONIALS: TestimonialItem[] = [
  {
    id: 'rn',
    author: 'Rahul Nayak',
    initials: 'RN',
    company: 'NB Homes',
    rating: 5,
    note: 'Verified 5.0 / 5.0 partner rating for NB Homes Enterprise — luxury real estate discovery portal, virtual tours, and automated WhatsApp lead routing managing ₹45 Cr+ inventory.',
  },
  {
    id: 'kg',
    author: 'Kusumatmaj Gadhwal',
    initials: 'KG',
    company: 'PublicSpark (publicspark.in)',
    rating: 5,
    note: 'Verified 5.0 / 5.0 partner rating for PublicSpark — Madhya Pradesh regional digital news & media portal delivering trusted local, administrative, and cultural reporting.',
  },
];

export const FAQS: FaqItem[] = [
  {
    id: 'faq-timeline',
    question: 'What is the typical delivery timeline for an engineering or AI project?',
    answer:
      'Most core projects ship within 4 to 6 weeks. Following our discovery and scoping sprint, we establish a guaranteed milestone calendar with weekly live staging demonstrations.',
    category: 'DELIVERY PIPELINE',
    highlight: 'DEPLOY (4-6 WEEKS)',
  },
  {
    id: 'faq-startups-enterprise',
    question: 'Do you work with early-stage startups or only enterprise clients?',
    answer:
      'Both. Our Starter plan is explicitly tailored for agile founders launching their minimum viable empire, while our Enterprise tier is designed for companies scaling beyond 10,000 concurrent users.',
    category: 'SYSTEM SCALABILITY',
    highlight: '10K+ CONCURRENT USERS',
  },
  {
    id: 'faq-ai-first',
    question: "What does 'AI-first engineering' mean in practice?",
    answer:
      "It means we don't treat AI as a gimmick or chatbot plugin. We design the core database schemas, APIs, and background job queues so autonomous AI agents can ingest inputs, make contextual decisions, and execute multi-step business actions 24/7.",
    category: 'CORE ARCHITECTURE',
    highlight: 'PERSISTENT MEMORY',
  },
  {
    id: 'faq-support',
    question: 'Do you offer post-launch maintenance and continuous support?',
    answer:
      'Yes. Every engagement includes dedicated post-launch monitoring. Growth and Enterprise contracts feature priority response times, 99.9% uptime SLAs, and an on-call engineering pod.',
    category: 'PRODUCTION OPERATIONS',
    highlight: 'SRE & ON-CALL POD',
  },
];

export const ADVISOR_KB: AdvisorEntry[] = [
  {
    id: 'kb-timeline',
    keys: ['time', 'long', 'week', 'delivery', 'timeline', 'schedule'],
    tag: 'DELIVERY PIPELINE',
    answer:
      'Most core engineering and AI projects ship within 4 to 6 weeks. After the discovery and scoping sprint, Domain Expanders sets a guaranteed milestone calendar with weekly live staging demos.',
    ctaText: 'Start a scoping sprint →',
    ctaHref: `${WHATSAPP_BASE}?text=${encodeURIComponent("Hi Domain Expanders! I'd like to scope a project timeline.")}`,
  },
  {
    id: 'kb-ai',
    keys: ['ai', 'agent', 'llm', 'automation', 'first'],
    tag: 'AI-FIRST ARCHITECTURE',
    answer:
      'AI-first engineering means core database schemas, APIs, and background queues are built so autonomous AI agents ingest inputs, make contextual decisions, and execute multi-step workflows 24/7 — targeting up to 85% reduction in manual operations.',
    ctaText: 'Explore AI Capabilities →',
    ctaHref: 'services.html#services',
  },
  {
    id: 'kb-publicspark',
    keys: ['publicspark', 'news', 'media', 'madhya', 'anuppur', 'umaria', 'maihar'],
    tag: 'CASE STUDY // 02',
    answer:
      'PublicSpark (publicspark.in) is a multi-language WordPress regional digital news portal for Madhya Pradesh covering Anuppur, Umaria, Maihar, Jaithari, and Bandhavgarh — featuring administrative/EOW investigative reports, festivals & astrology, and confidential tip-off reporting.',
    ctaText: 'Visit publicspark.in ↗',
    ctaHref: 'https://publicspark.in',
  },
  {
    id: 'kb-erp',
    keys: ['erp', 'school', 'de erp', 'records'],
    tag: 'CASE STUDY // 01',
    answer:
      'DE ERP Cloud processes 15 Lakh+ records across school & institutional networks with an accountant fee dashboard, multi-branch library module, biometric & QR attendance, and granular RBAC scheduling.',
    ctaText: 'Inspect Projects →',
    ctaHref: 'projects.html#work',
  },
  {
    id: 'kb-pricing',
    keys: ['startup', 'enterprise', 'plan', 'price', 'pricing', 'cost'],
    tag: 'ENGAGEMENT SCOPE',
    answer:
      'Domain Expanders works with both early-stage startups (Starter plan for launching your MVP) and enterprise teams scaling beyond 10,000+ concurrent users (Growth & Enterprise contracts with 99.9% uptime SLAs and an on-call pod).',
    ctaText: 'Request a Quote on WhatsApp ↗',
    ctaHref: `${WHATSAPP_BASE}?text=${encodeURIComponent('Hi Domain Expanders! I want to discuss project scope and pricing.')}`,
  },
  {
    id: 'kb-team',
    keys: ['team', 'lead', 'ceo', 'cto', 'founder', 'who', 'harsh', 'adarsh', 'ankit', 'anshu'],
    tag: 'LEADERSHIP // ABOUT US',
    answer:
      'Domain Expanders is led by Harsh Vardhan Mishra (Director & CEO), Ankit Mishra (MD), Adarsh Mishra (CMO), Anshu Soni (CTO), Priyanshu Keshrwani (R&D Lead), Aishwary Kumar (UI/UX Designer), Ankur Mishra (Marketing Head — NCR), and Raj Mishra (Marketing Head — Varanasi, Graphic Design & Social Media).',
    ctaText: 'Meet the Team →',
    ctaHref: 'about.html#about',
  },
  {
    id: 'kb-contact',
    keys: ['contact', 'email', 'phone', 'whatsapp', 'hours', 'call'],
    tag: '24H RESPONSE SLA',
    answer:
      `Reach us directly via email (${CONTACT.email}) or WhatsApp (${CONTACT.phoneDisplay}). Working hours: ${CONTACT.hours}.`,
    ctaText: 'Open Contact Channels →',
    ctaHref: '#contact',
  },
];

export const LEGAL_DOCS: Record<LegalDoc['id'], LegalDoc> = {
  imprint: {
    id: 'imprint',
    eyebrow: 'LEGAL // IMPRINT',
    title: 'Domain Expanders — Imprint',
    summary: 'Official organization details for Domain Expanders digital engineering and AI growth systems.',
    points: [
      'Organization: Domain Expanders',
      'Headquarters: India (Branches in NCR & Varanasi)',
      'Primary Email: domainexpanders7@gmail.com',
      'Support Line / WhatsApp: +91 78988 32506 (Mon–Sat, 9:00 AM – 8:00 PM IST)',
    ],
  },
  security: {
    id: 'security',
    eyebrow: 'TRUST // SECURITY',
    title: 'Security & Architecture Practices',
    summary: 'We engineer multi-tenant platforms, ERPs, and AI workflows with security built into every layer.',
    points: [
      'Role-Based Access Control (RBAC) with granular permissions & audit trails',
      'Tenant isolation across multi-tenant SaaS & cloud ERP deployments',
      'Encrypted transport (HTTPS/TLS) and environment-isolated credentials',
      'High-availability clustering targeting 99.9% uptime SLAs',
    ],
  },
  privacy: {
    id: 'privacy',
    eyebrow: 'LEGAL // PRIVACY',
    title: 'Privacy Overview',
    summary: 'This portfolio interface respects visitor privacy and collects no unconsented personal tracking data.',
    points: [
      'No invasive third-party advertising trackers or cookie walls',
      'Contact inquiries are initiated directly by you via WhatsApp or Email',
      'Click-to-copy actions run locally inside your browser clipboard API',
      'To request removal of any correspondence, email domainexpanders7@gmail.com',
    ],
  },
  vulnerability: {
    id: 'vulnerability',
    eyebrow: 'RESPONSIBLE DISCLOSURE',
    title: 'Report a Vulnerability',
    summary: 'If you discover a security issue in any Domain Expanders asset or client portal, please notify our engineering team promptly.',
    points: [
      'Email security reports directly to domainexpanders7@gmail.com',
      'Include affected URL, reproduction steps, and impact assessment',
      'Our core engineering pod reviews reports under our 24H response SLA',
      'Please avoid public disclosure until the issue is verified and resolved',
    ],
  },
};
