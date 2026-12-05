// The sample site's words: a small physiotherapy clinic, in each locale a site can be built in.
// The clinic is a stand-in (an invented street and postcode, a drama-range phone number and an example.com address),
// never the project's own details; every page marks its copy as such in a source comment.

import type { SiteLocale } from "@/lib/site-protocol"

export const SAMPLE_PAGE_IDS = ["home", "services", "about", "book", "contact"] as const
export type SamplePageId = (typeof SAMPLE_PAGE_IDS)[number]

type Link = { label: string; href: string }
type Meta = { title: string; description: string }

export type SampleCopy = {
  tagline: string
  summary: string
  targetUsers: string
  pages: Record<SamplePageId, { name: string; purpose: string; keyElements: string[] }>
  components: { bookingForm: string; contactForm: string }
  home: {
    meta: Meta
    hero: { eyebrow: string; title: string; lede: string; primary: Link; secondary: Link }
    steps: { eyebrow: string; title: string; lede: string; items: { title: string; text: string }[] }
    testimonials: { title: string; items: { quote: string; name: string; detail: string }[] }
    cta: { title: string; text: string; primary: Link; secondary: Link }
  }
  services: {
    meta: Meta
    hero: { eyebrow: string; title: string; lede: string; primary: Link; secondary: Link }
    services: {
      eyebrow: string
      title: string
      lede: string
      services: { name: string; description: string; duration: string; price: string }[]
    }
    pricing: {
      eyebrow: string
      title: string
      lede: string
      highlightLabel: string
      tiers: {
        name: string
        price: string
        period: string
        description: string
        features: string[]
        cta: Link
        highlighted?: true
      }[]
      note: string
    }
    faq: { title: string; items: { question: string; answer: string }[] }
  }
  about: {
    meta: Meta
    hero: { eyebrow: string; title: string; lede: string; primary: Link }
    team: { eyebrow: string; title: string; lede: string; members: { name: string; role: string; bio: string }[] }
    gallery: { title: string; placeholders: string[] }
  }
  book: {
    meta: Meta
    hero: { title: string; lede: string; primary: Link }
    booking: {
      title: string
      services: { id: string; name: string; duration: string; price: string }[]
      times: string[]
      closedWeekdays: number[]
      timeZone: string
    }
  }
  contact: {
    meta: Meta
    hero: { eyebrow: string; title: string; lede: string; details: { label: string; value: string }[] }
    contact: {
      title: string
      lede: string
      details: { address: string; phone: string; email: string; hours: string[] }
    }
  }
}

const EN: SampleCopy = {
  tagline: "Physiotherapy in Leith, Edinburgh",
  summary: "A physiotherapy clinic’s site with its treatments, prices, team and online booking.",
  targetUsers: "Runners, desk workers and anyone recovering from an injury or an operation",
  pages: {
    home: {
      name: "Home",
      purpose: "Say what the clinic treats, how a first visit works, and get people booking",
      keyElements: ["split hero", "first-visit steps", "patient quotes", "call to book"],
    },
    services: {
      name: "Treatments",
      purpose: "List every appointment with its length and price, the packages, and common questions",
      keyElements: ["statement hero", "price list", "packages", "questions"],
    },
    about: {
      name: "About",
      purpose: "Introduce the clinic and the physiotherapists people will see",
      keyElements: ["editorial hero", "team", "gallery"],
    },
    book: {
      name: "Book",
      purpose: "Book an appointment: a treatment, a day and a free time",
      keyElements: ["media hero", "booking form"],
    },
    contact: {
      name: "Contact",
      purpose: "Opening hours, the address and a message form",
      keyElements: ["statement hero with hours", "contact details", "message form"],
    },
  },
  components: {
    bookingForm: "The booking widget, saving each booking to the bookings collection",
    contactForm: "The contact section, saving each message to the enquiries collection",
  },
  home: {
    meta: {
      title: "Physiotherapy in Leith",
      description:
        "Assessment, hands-on treatment and rehab exercise for back pain, sports injuries and recovery after surgery. Book online.",
    },
    hero: {
      eyebrow: "Physiotherapy in Leith",
      title: "Get back to moving without thinking about it",
      lede: "We find out why it hurts, treat it with our hands and with exercise, and give you a plan you can follow at home. Every appointment is with a chartered physiotherapist.",
      primary: { label: "Book an assessment", href: "/book" },
      secondary: { label: "Treatments and prices", href: "/services" },
    },
    steps: {
      eyebrow: "Your first visit",
      title: "What happens at your first appointment",
      lede: "An hour with one physiotherapist, and no rush.",
      items: [
        {
          title: "We listen",
          text: "You tell us what happened, what makes it worse and what you want to get back to, whether that’s a 10k or a full night’s sleep.",
        },
        {
          title: "We assess",
          text: "We watch how you move, test strength and range, and explain what we think is going on in plain language.",
        },
        {
          title: "We treat",
          text: "Hands-on treatment where it helps, and your first exercises, so you leave feeling the difference and knowing what to do.",
        },
        {
          title: "We plan",
          text: "A written plan with your exercises, how often to do them and when to come back. Some people need one follow-up; some need six.",
        },
      ],
    },
    testimonials: {
      title: "What patients say",
      items: [
        {
          quote:
            "I’d had a sore lower back for two years and assumed I’d just live with it. After four sessions I can pick my daughter up again, and I actually do the exercises because they only take ten minutes.",
          name: "Morven",
          detail: "Lower back pain",
        },
        {
          quote:
            "They got me from crutches to the start line of a half marathon, and told me honestly whenever I was pushing too hard.",
          name: "Callum",
          detail: "Knee ligament repair",
        },
        {
          quote: "Clear, kind and never rushed. I always knew what the next step was.",
          name: "Priya",
          detail: "Frozen shoulder",
        },
      ],
    },
    cta: {
      title: "Not sure if physio is right for you?",
      text: "Book an initial assessment and we’ll tell you honestly whether physiotherapy will help. Or ask us a question first.",
      primary: { label: "Book an assessment", href: "/book" },
      secondary: { label: "Ask a question", href: "/contact" },
    },
  },
  services: {
    meta: {
      title: "Treatments and prices",
      description:
        "Physiotherapy assessments, follow-up treatment, sports massage and rehab after surgery in Leith, with every price and appointment length.",
    },
    hero: {
      eyebrow: "Treatments and prices",
      title: "Clear prices, and time to do the work properly",
      lede: "Every appointment is one to one with a chartered physiotherapist. Pay as you go, or save with a course if you need regular treatment.",
      primary: { label: "Book an appointment", href: "/book" },
      secondary: { label: "See the packages", href: "#packages" },
    },
    services: {
      eyebrow: "Treatments",
      title: "Appointments",
      lede: "Prices include exercise sheets, taping and a written summary of your visit.",
      services: [
        {
          name: "Initial assessment",
          description: "A full assessment, a diagnosis in plain language, your first treatment and a home exercise plan.",
          duration: "60 min",
          price: "£75",
        },
        {
          name: "Follow-up treatment",
          description: "Hands-on treatment, a check on your progress and new exercises as you improve.",
          duration: "45 min",
          price: "£60",
        },
        {
          name: "Sports massage",
          description: "Deep tissue work for tight, overworked muscles, before or after an event.",
          duration: "45 min",
          price: "£55",
        },
        {
          name: "Rehab after surgery",
          description: "Structured recovery after a joint replacement, ligament repair or fracture, following your surgeon’s protocol.",
          duration: "60 min",
          price: "£70",
        },
        {
          name: "Video consultation",
          description: "Advice, an exercise review and a progress check from home.",
          duration: "30 min",
          price: "£40",
        },
      ],
    },
    pricing: {
      eyebrow: "Packages",
      title: "Save with a course of treatment",
      lede: "For anyone who knows they’ll need regular sessions.",
      highlightLabel: "Best value",
      tiers: [
        {
          name: "Pay as you go",
          price: "£60",
          period: "per session",
          description: "For a one-off problem or an occasional check-in.",
          features: ["Any follow-up treatment", "No commitment", "Free to cancel up to 24 hours before"],
          cta: { label: "Book a session", href: "/book" },
        },
        {
          name: "Course of six",
          price: "£330",
          period: "for six sessions",
          description: "For a recovery plan that needs regular treatment.",
          features: ["Six 45-minute follow-up sessions", "Your plan reviewed at every visit", "Use them within six months"],
          cta: { label: "Start a course", href: "/book" },
          highlighted: true,
        },
        {
          name: "Rehab membership",
          price: "£95",
          period: "per month",
          description: "For long-term conditions and ongoing training support.",
          features: ["One 45-minute session a month", "Weekly rehab classes included", "Your programme updated monthly"],
          cta: { label: "Ask about membership", href: "/contact" },
        },
      ],
      note: "Paying through private health insurance? Bring your authorisation code to your first visit and we’ll bill your insurer directly.",
    },
    faq: {
      title: "Questions before you book",
      items: [
        {
          question: "Do I need a referral from my GP?",
          answer:
            "No, you can book directly. If you’re claiming on health insurance, check whether your insurer needs a GP referral first.",
        },
        {
          question: "What should I wear?",
          answer:
            "Something comfortable that lets us see and move the area we’re treating: shorts for knees and hips, a vest top for shoulders and neck.",
        },
        {
          question: "How many sessions will I need?",
          answer:
            "It depends on the problem and how long you’ve had it. We’ll give you an honest estimate at the end of your assessment and review it as you go.",
        },
        {
          question: "What if I need to cancel?",
          answer:
            "Cancel or move your appointment up to 24 hours before at no charge. Later than that, we charge half the session fee.",
        },
        {
          question: "Is there parking?",
          answer: "Pay-and-display parking is on the street outside, and the nearest bus stops are a few minutes’ walk away.",
        },
      ],
    },
  },
  about: {
    meta: {
      title: "About the clinic",
      description: "A small, independent physiotherapy clinic in Leith. Meet the physiotherapists and see the treatment rooms.",
    },
    hero: {
      eyebrow: "About the clinic",
      title: "A small clinic where you see the same physiotherapist every time",
      lede: "We have three treatment rooms and a rehab studio, so there’s room to assess you properly and space to practise your exercises before you take them home.",
      primary: { label: "Meet the team", href: "#team" },
    },
    team: {
      eyebrow: "The team",
      title: "Who you’ll see",
      lede: "Every physiotherapist here is chartered and registered with the Health and Care Professions Council.",
      members: [
        {
          name: "Eilidh Fraser",
          role: "Clinical lead and physiotherapist",
          bio: "Eilidh worked in NHS outpatient physiotherapy before opening the clinic. She treats back and neck pain and leads our rehab after surgery.",
        },
        {
          name: "Tom Okafor",
          role: "Sports physiotherapist",
          bio: "Works with runners, climbers and five-a-side regulars, and runs the Thursday strength class.",
        },
        {
          name: "Ana Ribeiro",
          role: "Physiotherapist",
          bio: "Treats shoulders, hands and wrists, and runs our video consultations.",
        },
        {
          name: "Graham Bell",
          role: "Sports massage therapist",
          bio: "Deep tissue and pre-event massage, mostly for runners and cyclists.",
        },
      ],
    },
    gallery: {
      title: "Inside the clinic",
      placeholders: ["Reception", "A treatment room", "The rehab studio", "Exercise equipment"],
    },
  },
  book: {
    meta: {
      title: "Book an appointment",
      description: "Choose a treatment, a day and a time, and book your physiotherapy appointment online.",
    },
    hero: {
      title: "Book an appointment",
      lede: "Choose a treatment, a day and a time. If you’re not sure which appointment you need, start with an initial assessment.",
      primary: { label: "Compare treatments", href: "/services" },
    },
    booking: {
      title: "Choose your appointment",
      services: [
        { id: "assessment", name: "Initial assessment", duration: "60 min", price: "£75" },
        { id: "follow-up", name: "Follow-up treatment", duration: "45 min", price: "£60" },
        { id: "sports-massage", name: "Sports massage", duration: "45 min", price: "£55" },
        { id: "video", name: "Video consultation", duration: "30 min", price: "£40" },
      ],
      times: ["08:00", "09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00", "17:00", "18:00"],
      closedWeekdays: [0],
      timeZone: "Europe/London",
    },
  },
  contact: {
    meta: {
      title: "Contact",
      description: "Call, email or send the clinic a message. Opening hours, the address and how to find us.",
    },
    hero: {
      eyebrow: "Contact",
      title: "Ask us anything before you book",
      lede: "Not sure whether physiotherapy will help, or which appointment you need? Send a message and a physiotherapist will reply.",
      details: [
        { label: "Open", value: "Monday to Saturday" },
        { label: "Hours", value: "8am to 7pm" },
        { label: "Where", value: "Example Lane, Leith" },
      ],
    },
    contact: {
      title: "Send us a message",
      lede: "We reply to every message within one working day. For anything urgent, call the clinic.",
      details: {
        address: "1 Example Lane\nLeith, Edinburgh\nEX0 0EX",
        phone: "0131 496 0123",
        email: "hello@example.com",
        hours: ["Monday to Saturday, 8am to 7pm", "Closed on Sundays"],
      },
    },
  },
}

const AR: SampleCopy = {
  tagline: "علاج طبيعي في الرياض",
  summary: "موقع عيادة علاج طبيعي يعرض العلاجات والأسعار والفريق، ويتيح حجز المواعيد عبر الإنترنت.",
  targetUsers: "الرياضيون، وأصحاب الأعمال المكتبية، ومن يتعافون من إصابة أو عملية جراحية",
  pages: {
    home: {
      name: "الرئيسية",
      purpose: "التعريف بما تعالجه العيادة وكيف تجري الزيارة الأولى، ودعوة الزوار إلى الحجز",
      keyElements: ["واجهة مقسومة", "خطوات الزيارة الأولى", "آراء المراجعين", "دعوة إلى الحجز"],
    },
    services: {
      name: "العلاجات",
      purpose: "عرض كل موعد بمدته وسعره، والباقات، والأسئلة الشائعة",
      keyElements: ["واجهة نصية", "قائمة الأسعار", "الباقات", "الأسئلة"],
    },
    about: {
      name: "من نحن",
      purpose: "التعريف بالعيادة وبالأخصائيين الذين سيقابلهم المراجعون",
      keyElements: ["واجهة تحريرية", "الفريق", "معرض الصور"],
    },
    book: {
      name: "احجز",
      purpose: "حجز موعد: علاج ويوم ووقت متاح",
      keyElements: ["واجهة بصورة", "نموذج الحجز"],
    },
    contact: {
      name: "تواصل معنا",
      purpose: "ساعات العمل والعنوان ونموذج للمراسلة",
      keyElements: ["واجهة نصية بساعات العمل", "بيانات التواصل", "نموذج المراسلة"],
    },
  },
  components: {
    bookingForm: "أداة الحجز، تحفظ كل حجز في مجموعة الحجوزات",
    contactForm: "قسم التواصل، يحفظ كل رسالة في مجموعة الاستفسارات",
  },
  home: {
    meta: {
      title: "علاج طبيعي في الرياض",
      description: "تقييم وعلاج يدوي وتمارين تأهيلية لآلام الظهر والإصابات الرياضية والتعافي بعد العمليات. احجز موعدك عبر الإنترنت.",
    },
    hero: {
      eyebrow: "علاج طبيعي في الرياض",
      title: "عُد إلى الحركة دون أن تفكر في الألم",
      lede: "نبحث عن سبب الألم، ونعالجه بأيدينا وبالتمارين، ونعطيك خطة تتابعها في البيت. كل موعد مع أخصائي علاج طبيعي مرخّص.",
      primary: { label: "احجز تقييمًا", href: "/book" },
      secondary: { label: "العلاجات والأسعار", href: "/services" },
    },
    steps: {
      eyebrow: "زيارتك الأولى",
      title: "ماذا يحدث في موعدك الأول",
      lede: "ساعة كاملة مع أخصائي واحد، دون استعجال.",
      items: [
        {
          title: "نستمع إليك",
          text: "تخبرنا بما حدث، وما يزيد الألم، وما تريد العودة إليه، سواء كان الجري أو نومًا هادئًا طوال الليل.",
        },
        {
          title: "نقيّم حالتك",
          text: "نراقب طريقة حركتك، ونختبر القوة ومدى الحركة، ونشرح لك ما نظن أنه يحدث بلغة واضحة.",
        },
        {
          title: "نعالج",
          text: "علاج يدوي حيث يفيد، وأول تمارينك، لتغادر وأنت تشعر بالفرق وتعرف ما عليك فعله.",
        },
        {
          title: "نخطط",
          text: "خطة مكتوبة فيها تمارينك، وعدد مرات أدائها، وموعد عودتك. بعض الناس يحتاجون جلسة متابعة واحدة، وبعضهم ست جلسات.",
        },
      ],
    },
    testimonials: {
      title: "ماذا يقول مراجعونا",
      items: [
        {
          quote:
            "كنت أعاني من ألم أسفل الظهر منذ سنتين، وظننت أنني سأتعايش معه. بعد أربع جلسات عدت أحمل ابنتي من جديد، وأؤدي التمارين فعلًا لأنها لا تستغرق أكثر من عشر دقائق.",
          name: "نورة",
          detail: "ألم أسفل الظهر",
        },
        {
          quote: "أوصلوني من العكازين إلى خط بداية نصف الماراثون، وكانوا صريحين معي كلما بالغت في الضغط على نفسي.",
          name: "فيصل",
          detail: "إصلاح رباط الركبة",
        },
        {
          quote: "واضحون ولطفاء ولا يستعجلون أبدًا. كنت أعرف دائمًا ما الخطوة التالية.",
          name: "ريم",
          detail: "تيبّس الكتف",
        },
      ],
    },
    cta: {
      title: "لست متأكدًا إن كان العلاج الطبيعي مناسبًا لك؟",
      text: "احجز تقييمًا أوليًا وسنخبرك بصراحة إن كان العلاج الطبيعي سيفيدك. أو اطرح سؤالك علينا أولًا.",
      primary: { label: "احجز تقييمًا", href: "/book" },
      secondary: { label: "اطرح سؤالًا", href: "/contact" },
    },
  },
  services: {
    meta: {
      title: "العلاجات والأسعار",
      description: "تقييمات العلاج الطبيعي وجلسات المتابعة والتدليك الرياضي والتأهيل بعد العمليات في الرياض، مع سعر كل موعد ومدته.",
    },
    hero: {
      eyebrow: "العلاجات والأسعار",
      title: "أسعار واضحة، ووقت كافٍ لإتقان العمل",
      lede: "كل موعد فردي مع أخصائي علاج طبيعي مرخّص. ادفع لكل جلسة، أو وفّر مع باقة إذا كنت تحتاج إلى علاج منتظم.",
      primary: { label: "احجز موعدًا", href: "/book" },
      secondary: { label: "اطّلع على الباقات", href: "#packages" },
    },
    services: {
      eyebrow: "العلاجات",
      title: "المواعيد",
      lede: "تشمل الأسعار أوراق التمارين والشريط اللاصق وملخصًا مكتوبًا لزيارتك.",
      services: [
        {
          name: "التقييم الأولي",
          description: "تقييم كامل، وتشخيص بلغة واضحة، وأول جلسة علاج، وخطة تمارين منزلية.",
          duration: "60 دقيقة",
          price: "300 ر.س",
        },
        {
          name: "جلسة متابعة",
          description: "علاج يدوي، ومتابعة لتقدّمك، وتمارين جديدة كلما تحسّنت.",
          duration: "45 دقيقة",
          price: "250 ر.س",
        },
        {
          name: "تدليك رياضي",
          description: "تدليك عميق للعضلات المشدودة والمرهقة، قبل المنافسة أو بعدها.",
          duration: "45 دقيقة",
          price: "220 ر.س",
        },
        {
          name: "التأهيل بعد العمليات",
          description: "تعافٍ منظّم بعد استبدال المفاصل أو إصلاح الأربطة أو الكسور، وفق بروتوكول جرّاحك.",
          duration: "60 دقيقة",
          price: "300 ر.س",
        },
        {
          name: "استشارة مرئية",
          description: "نصائح ومراجعة للتمارين ومتابعة لتقدّمك وأنت في بيتك.",
          duration: "30 دقيقة",
          price: "150 ر.س",
        },
      ],
    },
    pricing: {
      eyebrow: "الباقات",
      title: "وفّر مع باقة علاجية",
      lede: "لمن يعرف أنه سيحتاج إلى جلسات منتظمة.",
      highlightLabel: "الأوفر",
      tiers: [
        {
          name: "الدفع لكل جلسة",
          price: "250 ر.س",
          period: "للجلسة",
          description: "لمشكلة عابرة أو مراجعة بين حين وآخر.",
          features: ["أي جلسة متابعة", "دون أي التزام", "إلغاء مجاني قبل الموعد بـ24 ساعة"],
          cta: { label: "احجز جلسة", href: "/book" },
        },
        {
          name: "باقة الست جلسات",
          price: "1,350 ر.س",
          period: "لست جلسات",
          description: "لخطة تعافٍ تحتاج إلى علاج منتظم.",
          features: ["ست جلسات متابعة مدة كل منها 45 دقيقة", "مراجعة خطتك في كل زيارة", "صالحة لمدة ستة أشهر"],
          cta: { label: "ابدأ الباقة", href: "/book" },
          highlighted: true,
        },
        {
          name: "العضوية التأهيلية",
          price: "400 ر.س",
          period: "شهريًا",
          description: "للحالات المزمنة ودعم التدريب المستمر.",
          features: ["جلسة مدتها 45 دقيقة كل شهر", "حصص التأهيل الأسبوعية مشمولة", "تحديث برنامجك كل شهر"],
          cta: { label: "اسأل عن العضوية", href: "/contact" },
        },
      ],
      note: "تدفع عن طريق التأمين الصحي؟ أحضر رقم الموافقة إلى زيارتك الأولى، ونتولى نحن المطالبة مع شركة التأمين.",
    },
    faq: {
      title: "أسئلة قبل الحجز",
      items: [
        {
          question: "هل أحتاج إلى إحالة من طبيب؟",
          answer: "لا، يمكنك الحجز مباشرة. وإذا كنت ستستخدم التأمين الصحي، فتأكد أولًا مما إذا كانت شركة التأمين تشترط إحالة طبية.",
        },
        {
          question: "ماذا ألبس؟",
          answer: "ملابس رياضية مريحة تسمح لنا برؤية المنطقة التي نعالجها وتحريكها. غرف العلاج خاصة، ويمكنك أن تطلب أخصائيًا أو أخصائية.",
        },
        {
          question: "كم جلسة سأحتاج؟",
          answer: "يعتمد ذلك على المشكلة ومنذ متى تعاني منها. سنعطيك تقديرًا صريحًا في نهاية التقييم، ونراجعه معك أثناء العلاج.",
        },
        {
          question: "ماذا لو احتجت إلى الإلغاء؟",
          answer: "يمكنك إلغاء موعدك أو تغييره مجانًا قبل موعده بـ24 ساعة. وبعد ذلك نحتسب نصف رسوم الجلسة.",
        },
        {
          question: "هل يوجد موقف للسيارات؟",
          answer: "نعم، يوجد موقف مجاني للمراجعين أمام العيادة مباشرة.",
        },
      ],
    },
  },
  about: {
    meta: {
      title: "عن العيادة",
      description: "عيادة علاج طبيعي صغيرة ومستقلة في الرياض. تعرّف إلى الأخصائيين وشاهد غرف العلاج.",
    },
    hero: {
      eyebrow: "عن العيادة",
      title: "عيادة صغيرة تقابل فيها الأخصائي نفسه في كل زيارة",
      lede: "لدينا ثلاث غرف علاج واستوديو للتأهيل، ليكون هناك متسع لتقييمك كما يجب، ومكان تتدرب فيه على تمارينك قبل أن تأخذها معك إلى البيت.",
      primary: { label: "تعرّف إلى الفريق", href: "#team" },
    },
    team: {
      eyebrow: "الفريق",
      title: "من ستقابل",
      lede: "جميع أخصائيينا مرخّصون من الهيئة السعودية للتخصصات الصحية.",
      members: [
        {
          name: "سارة العتيبي",
          role: "المديرة الطبية وأخصائية علاج طبيعي",
          bio: "عملت سارة في العيادات الخارجية للعلاج الطبيعي قبل أن تفتتح العيادة. تعالج آلام الظهر والرقبة، وتقود برنامج التأهيل بعد العمليات.",
        },
        {
          name: "خالد الحربي",
          role: "أخصائي علاج طبيعي رياضي",
          bio: "يعمل مع العدّائين ولاعبي كرة القدم ورواد الصالات الرياضية، ويقدّم حصة القوة مساء الخميس.",
        },
        {
          name: "لمى القحطاني",
          role: "أخصائية علاج طبيعي",
          bio: "تعالج الكتف واليد والمعصم، وتقدّم استشاراتنا المرئية.",
        },
        {
          name: "عمر الشهري",
          role: "معالج تدليك رياضي",
          bio: "تدليك عميق وتدليك ما قبل المنافسة، للعدّائين وراكبي الدراجات في الغالب.",
        },
      ],
    },
    gallery: {
      title: "داخل العيادة",
      placeholders: ["الاستقبال", "إحدى غرف العلاج", "استوديو التأهيل", "أدوات التمارين"],
    },
  },
  book: {
    meta: {
      title: "احجز موعدًا",
      description: "اختر العلاج واليوم والوقت، واحجز موعد العلاج الطبيعي عبر الإنترنت.",
    },
    hero: {
      title: "احجز موعدًا",
      lede: "اختر العلاج واليوم والوقت. إذا لم تكن متأكدًا من الموعد الذي تحتاجه، فابدأ بالتقييم الأولي.",
      primary: { label: "قارن بين العلاجات", href: "/services" },
    },
    booking: {
      title: "اختر موعدك",
      services: [
        { id: "assessment", name: "التقييم الأولي", duration: "60 دقيقة", price: "300 ر.س" },
        { id: "follow-up", name: "جلسة متابعة", duration: "45 دقيقة", price: "250 ر.س" },
        { id: "sports-massage", name: "تدليك رياضي", duration: "45 دقيقة", price: "220 ر.س" },
        { id: "video", name: "استشارة مرئية", duration: "30 دقيقة", price: "150 ر.س" },
      ],
      times: ["09:00", "10:00", "11:00", "12:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00"],
      closedWeekdays: [5],
      timeZone: "Asia/Riyadh",
    },
  },
  contact: {
    meta: {
      title: "تواصل معنا",
      description: "اتصل بالعيادة أو راسلنا. ساعات العمل والعنوان وطريقة الوصول إلينا.",
    },
    hero: {
      eyebrow: "تواصل معنا",
      title: "اسألنا عن أي شيء قبل أن تحجز",
      lede: "لست متأكدًا إن كان العلاج الطبيعي سيفيدك، أو أي موعد تحتاج؟ أرسل رسالة وسيرد عليك أحد الأخصائيين.",
      details: [
        { label: "أيام العمل", value: "من السبت إلى الخميس" },
        { label: "الساعات", value: "9 صباحًا حتى 10 مساءً" },
        { label: "الموقع", value: "حي النموذج، الرياض" },
      ],
    },
    contact: {
      title: "أرسل لنا رسالة",
      lede: "نرد على كل رسالة خلال يوم عمل واحد. وللحالات العاجلة، اتصل بالعيادة.",
      details: {
        address: "1 شارع المثال، حي النموذج\nالرياض 00000",
        phone: "+966 11 000 0000",
        email: "hello@example.com",
        hours: ["من السبت إلى الخميس، 9 صباحًا حتى 10 مساءً", "مغلق يوم الجمعة"],
      },
    },
  },
}

export const SAMPLE_COPY: Record<SiteLocale, SampleCopy> = { en: EN, ar: AR }
