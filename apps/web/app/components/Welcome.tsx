"use client";
import { useEffect, useRef, useState } from "react";
import type { Strings } from "../../lib/i18n";
import { ArrowRightIcon, CheckIcon, LaptopIcon, PhoneIcon, TvIcon } from "./Icons";
import { LogoMark } from "./Logo";

// The empty chat: the logo, what the assistant does (slides that change by themselves and can be
// swiped), and example questions. The pictures are drawn with plain elements, no image files.

const SLIDE_MS = 4000;

export interface WelcomeProps {
  t: Strings;
  disabled: boolean;
  onExample: (text: string) => void;
}

export function Welcome({ t, disabled, onExample }: WelcomeProps) {
  return (
    <div className="flex flex-col items-center pt-4 text-center" data-testid="chat-empty">
      <div className="relative">
        <div className="absolute -inset-6 rounded-full bg-accent/20 blur-2xl" aria-hidden="true" />
        <LogoMark size={68} twinkle className="animate-float relative rounded-[20px] shadow-accent" />
      </div>
      <h2 className="tracking-display mt-5 max-w-[19rem] text-[24px] leading-[1.15] font-semibold">{t.welcomeTitle}</h2>
      <p className="mt-2 max-w-[18rem] text-[14px] text-hint">{t.welcomeBody}</p>

      <FeatureSlides t={t} />

      <div className="mt-5 flex w-full flex-col gap-2 text-left">
        <p className="px-1 text-[12px] font-medium tracking-wide text-hint uppercase">{t.chatExamplesTitle}</p>
        {t.chatExamples.map((example, i) => (
          <button
            key={example}
            type="button"
            onClick={() => onExample(example)}
            disabled={disabled}
            className="animate-fade-up flex min-h-12 items-center justify-between gap-3 rounded-full border border-line bg-section py-2 pr-2 pl-4 text-left text-[14px] shadow-pill transition-transform duration-150 active:scale-[0.98] disabled:opacity-50"
            style={{ animationDelay: `${120 + i * 70}ms` }}
          >
            <span>{example}</span>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface text-hint">
              <ArrowRightIcon size={16} />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function FeatureSlides({ t }: { t: Strings }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = t.features.length;

  // Follow the scroll position, so a swipe moves the dots too.
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };

  const goTo = (i: number) => {
    const el = scroller.current;
    if (!el) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: i * el.clientWidth, behavior: smooth ? "smooth" : "auto" });
  };

  useEffect(() => {
    if (paused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      const el = scroller.current;
      if (!el || el.offsetParent === null) return; // not on screen (other tab)
      const next = (Math.round(el.scrollLeft / el.clientWidth) + 1) % count;
      el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
    }, SLIDE_MS);
    return () => clearInterval(timer);
  }, [paused, count]);

  return (
    <section className="mt-6 w-full" aria-roledescription="carousel" data-testid="feature-slides">
      <div
        ref={scroller}
        onScroll={onScroll}
        onTouchStart={() => setPaused(true)}
        onTouchEnd={() => setPaused(false)}
        onPointerEnter={() => setPaused(true)}
        onPointerLeave={() => setPaused(false)}
        className="no-scrollbar flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-card bg-section shadow-card"
      >
        {t.features.map((feature, i) => (
          <div key={feature.title} className="w-full shrink-0 snap-center p-4 text-left" aria-roledescription="slide" aria-label={`${i + 1} / ${count}`}>
            <div className="relative h-[124px] overflow-hidden rounded-tile bg-surface">{[<AdvertsArt key="a" />, <BudgetArt key="b" />, <LanguageArt key="c" />][i]}</div>
            <h3 className="tracking-title mt-3 text-[16px] font-semibold">{feature.title}</h3>
            <p className="mt-0.5 text-[13px] leading-snug text-hint">{feature.body}</p>
          </div>
        ))}
      </div>
      <div className="mt-3 flex justify-center gap-1.5">
        {t.features.map((feature, i) => (
          <button
            key={feature.title}
            type="button"
            onClick={() => goTo(i)}
            aria-label={t.showSlide(i + 1)}
            aria-current={i === index}
            className="grid h-6 place-items-center px-0.5"
          >
            <span className={`block h-1.5 rounded-full transition-all duration-300 ${i === index ? "w-5 bg-fg" : "w-1.5 bg-stone"}`} />
          </button>
        ))}
      </div>
    </section>
  );
}

/** Three small advert cards floating, one with a price. */
function AdvertsArt() {
  const card = "absolute flex items-center gap-2 rounded-[14px] bg-section p-2 shadow-card animate-float";
  return (
    <div aria-hidden="true">
      <div className={`${card} top-3 left-[6%] z-10 w-[46%]`} style={{ "--tilt": "-4deg" } as React.CSSProperties}>
        <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-surface">
          <LaptopIcon size={18} />
        </span>
        <span className="flex flex-1 flex-col gap-1">
          <span className="h-1.5 w-4/5 rounded-full bg-stone" />
          <span className="text-[11px] font-semibold">58,500 ETB</span>
        </span>
      </div>
      <div className={`${card} top-[38px] right-[5%] z-20 w-[42%]`} style={{ "--tilt": "3deg", animationDelay: "-1.6s" } as React.CSSProperties}>
        <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-surface">
          <PhoneIcon size={18} />
        </span>
        <span className="flex flex-1 flex-col gap-1">
          <span className="h-1.5 w-3/4 rounded-full bg-stone" />
          <span className="h-1.5 w-1/2 rounded-full bg-stone/70" />
        </span>
      </div>
      <div className={`${card} bottom-2 left-[14%] w-[40%]`} style={{ "--tilt": "-1deg", animationDelay: "-3s" } as React.CSSProperties}>
        <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-surface">
          <TvIcon size={18} />
        </span>
        <span className="flex flex-1 flex-col gap-1">
          <span className="h-1.5 w-2/3 rounded-full bg-stone" />
          <span className="h-1.5 w-2/5 rounded-full bg-stone/70" />
        </span>
      </div>
    </div>
  );
}

/** A budget slider with picks that fit under it. */
function BudgetArt() {
  return (
    <div className="absolute inset-0 flex flex-col justify-center gap-3 px-5" aria-hidden="true">
      <div className="flex items-center justify-between text-[11px] text-hint">
        <span>0</span>
        <span className="rounded-full bg-fg px-2 py-0.5 font-medium text-bg">≤ 60,000 ETB</span>
      </div>
      <div className="relative h-2 rounded-full bg-stone/60">
        <div className="absolute inset-y-0 left-0 w-[62%] rounded-full bg-accent" />
        <div className="absolute top-1/2 left-[62%] h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-accent bg-section shadow-accent" />
      </div>
      <div className="flex gap-2">
        {["52k", "57k", "59k"].map((price, i) => (
          <span key={price} className="animate-fade-up flex flex-1 items-center gap-1 rounded-full bg-section px-2 py-1 text-[11px] font-medium shadow-pill" style={{ animationDelay: `${i * 120}ms` }}>
            <CheckIcon size={13} className="text-accent" />
            {price}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The same question in Amharic and English. */
function LanguageArt() {
  return (
    <div className="absolute inset-0 flex flex-col justify-center gap-2 px-5" aria-hidden="true">
      <span className="animate-float self-end rounded-[16px] rounded-br-md bg-bubble px-3 py-1.5 text-[13px] text-bubble-fg">ላፕቶፕ ለፕሮግራሚንግ፣ 60 ሺ</span>
      <span className="animate-float self-start rounded-[16px] rounded-bl-md bg-section px-3 py-1.5 text-[13px] shadow-pill" style={{ animationDelay: "-1.2s" }}>
        Laptop for coding, 60k
      </span>
      <span className="flex items-center gap-1 self-end text-[11px] text-hint">
        <span className="h-1.5 w-1.5 rounded-full bg-accent" /> EN · አማ
      </span>
    </div>
  );
}
