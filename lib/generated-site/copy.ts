// The words a generated site's shell and widgets show, in each locale it can be built in.
// Client-safe: no imports beyond types.

import type { SiteLocale } from "@/lib/site-protocol"

export type SiteUiCopy = {
  skipToContent: string
  menu: string
  closeMenu: string
  primaryNav: string
  footerNav: string
  theme: string
  signIn: string
  loading: string
  errorTitle: string
  errorText: string
  tryAgain: string
  notFoundTitle: string
  notFoundText: string
  backHome: string
  admin: string
  booking: {
    service: string
    date: string
    time: string
    name: string
    email: string
    phone: string
    notes: string
    submit: string
    submitting: string
    success: string
    error: string
    taken: string
    /** Read after each required group's name as well as shown under a missing answer, so a single word. */
    required: string
    invalidEmail: string
    noTimes: string
  }
  contact: {
    name: string
    email: string
    message: string
    submit: string
    submitting: string
    success: string
    error: string
    required: string
    invalidEmail: string
  }
}

export const SITE_UI_COPY: Record<SiteLocale, SiteUiCopy> = {
  en: {
    skipToContent: "Skip to content",
    menu: "Menu",
    closeMenu: "Close menu",
    primaryNav: "Main navigation",
    footerNav: "Footer navigation",
    theme: "Dark mode",
    signIn: "Sign in",
    loading: "Loading…",
    errorTitle: "Something went wrong",
    errorText: "This page couldn't load. Try again, or come back in a few minutes.",
    tryAgain: "Try again",
    notFoundTitle: "Page not found",
    notFoundText: "The page you're looking for doesn't exist or has moved.",
    backHome: "Back to the home page",
    admin: "Admin",
    booking: {
      service: "Service",
      date: "Date",
      time: "Time",
      name: "Your name",
      email: "Email",
      phone: "Phone (optional)",
      notes: "Anything we should know? (optional)",
      submit: "Confirm booking",
      submitting: "Booking…",
      success: "You're booked in. We look forward to seeing you.",
      error: "We couldn't save your booking. Please try again.",
      taken: "already booked",
      required: "Required",
      invalidEmail: "Enter an email address like name@example.com",
      noTimes: "No times are free on this day. Try another date.",
    },
    contact: {
      name: "Your name",
      email: "Email",
      message: "Message",
      submit: "Send message",
      submitting: "Sending…",
      success: "Thanks for your message. We'll reply soon.",
      error: "Your message didn't send. Please try again.",
      required: "Please fill in this field.",
      invalidEmail: "Enter an email address like name@example.com",
    },
  },
  ar: {
    skipToContent: "انتقل إلى المحتوى",
    menu: "القائمة",
    closeMenu: "إغلاق القائمة",
    primaryNav: "التنقل الرئيسي",
    footerNav: "روابط أسفل الصفحة",
    theme: "الوضع الداكن",
    signIn: "تسجيل الدخول",
    loading: "جارٍ التحميل…",
    errorTitle: "حدث خطأ ما",
    errorText: "تعذّر تحميل هذه الصفحة. حاول مرة أخرى، أو عد بعد بضع دقائق.",
    tryAgain: "حاول مرة أخرى",
    notFoundTitle: "الصفحة غير موجودة",
    notFoundText: "الصفحة التي تبحث عنها غير موجودة أو نُقلت إلى مكان آخر.",
    backHome: "العودة إلى الصفحة الرئيسية",
    admin: "لوحة الإدارة",
    booking: {
      service: "الخدمة",
      date: "التاريخ",
      time: "الوقت",
      name: "الاسم",
      email: "البريد الإلكتروني",
      phone: "رقم الهاتف (اختياري)",
      notes: "هل هناك ما يجب أن نعرفه؟ (اختياري)",
      submit: "تأكيد الحجز",
      submitting: "جارٍ الحجز…",
      success: "تم حجز موعدك. نتطلع إلى رؤيتك.",
      error: "تعذّر حفظ الحجز. يُرجى المحاولة مرة أخرى.",
      taken: "محجوز",
      required: "مطلوب",
      invalidEmail: "أدخل بريدًا إلكترونيًا صحيحًا، مثل name@example.com",
      noTimes: "لا توجد أوقات متاحة في هذا اليوم. جرّب تاريخًا آخر.",
    },
    contact: {
      name: "الاسم",
      email: "البريد الإلكتروني",
      message: "الرسالة",
      submit: "إرسال الرسالة",
      submitting: "جارٍ الإرسال…",
      success: "شكرًا لرسالتك. سنرد عليك قريبًا.",
      error: "لم تُرسل رسالتك. يُرجى المحاولة مرة أخرى.",
      required: "يُرجى تعبئة هذا الحقل.",
      invalidEmail: "أدخل بريدًا إلكترونيًا صحيحًا، مثل name@example.com",
    },
  },
}
