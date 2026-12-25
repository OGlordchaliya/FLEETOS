'use client';

import React, { useId } from 'react';
import Image from 'next/image';
import { cn } from '@/lib/utils';

// Use clipPath for clean geometric cuts.
// Use mask for blurry, faded, or complex visual effects.

export interface ClipDivProps {
  children?: React.ReactNode;
  imgSrc?: string;
  imgAlt?: string;
  className?: string;
  overlayClassName?: string;
  contentClassName?: string;
  maskMode?: 'clip' | 'mask';
  priority?: boolean;
}

const DEFAULT_SHOWCASE_IMAGE = '/skiperv1/common/img_p11.png';

const Skiper66 = ({
  imgSrc = DEFAULT_SHOWCASE_IMAGE,
  title = 'Hover Me',
  className,
}: {
  imgSrc?: string;
  title?: string;
  className?: string;
}) => {
  return (
    <div
      className={cn(
        'relative flex h-full w-full items-center justify-center bg-[#f5f4f3] p-4 sm:p-6',
        className,
      )}
    >
      <ClipDiv imgSrc={imgSrc} imgAlt={title}>
        <h1 className="font-cal-sans text-3xl text-red-500 drop-shadow-sm sm:text-4xl">
          {title}
        </h1>
      </ClipDiv>
    </div>
  );
};

const ClipDiv = ({
  children,
  imgSrc = DEFAULT_SHOWCASE_IMAGE,
  imgAlt = 'FleetOS showcase surface',
  className,
  overlayClassName,
  contentClassName,
  maskMode = 'clip',
  priority = false,
}: ClipDivProps) => {
  const rawId = useId();
  const safeUid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const clipId = `customMask-${safeUid}`;
  const fadeMaskId = `customFadeMask-${safeUid}`;

  const style: React.CSSProperties =
    maskMode === 'mask'
      ? {
          maskImage: `url(#${fadeMaskId})`,
          WebkitMaskImage: `url(#${fadeMaskId})`,
          maskSize: '100% 100%',
          WebkitMaskSize: '100% 100%',
        }
      : {
          clipPath: `url(#${clipId})`,
        };

  return (
    <div className="relative flex w-full items-center justify-center">
      <SvgMask clipId={clipId} fadeMaskId={fadeMaskId} />
      <div
        style={style}
        className={cn(
          'group relative flex aspect-video w-full items-center justify-center overflow-hidden bg-[#18181b] lg:w-[80%]',
          className,
        )}
      >
        <Image
          src={imgSrc}
          alt={imgAlt}
          fill
          unoptimized
          priority={priority}
          sizes="(max-width: 1024px) 100vw, 80vw"
          className="duration-400 object-cover transition-all ease-in-out group-hover:scale-110"
        />

        {/* overlay */}
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0 size-full bg-black/15 transition-colors duration-300 group-hover:bg-black/25',
            overlayClassName,
          )}
        />

        {/* children */}
        {children ? (
          <div
            className={cn(
              'relative z-10 flex w-full items-center justify-center px-6 text-center',
              contentClassName,
            )}
          >
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export { ClipDiv, Skiper66, SvgMask };

const SvgMask = ({
  clipId = 'customMask001',
  fadeMaskId = 'customFadeMask001',
}: {
  clipId?: string;
  fadeMaskId?: string;
}) => {
  const pathData =
    'M457.525 1.148c-20.789-3.198-193.979 1.16-283.854 2.496 11.104-.178 1.297-2.868-81.146-2.496-103.5.468-86 102.499-86 109.999s-7 524.5-6.5 547.5 10 59 6.5 99c-2.8 32-1.167 234.667 0 332.003.5 75 62.5 66.5 67 68.5s38.5 0 81.5 0 436 6 526 10.5 438.995-.5 505.495 0 330.01-12.5 417.51-12.5 230.99 2 270.99 0 40.5-16 51-31.5 12.5-61 12.5-105.5c0-44.503 7.01-274.504 7.01-348.004s-3.51-159.998-7.01-230.998 0-256.002 0-318.002 7.01-92.998-22.5-110.999c-18.79-11.471-81.99-9.999-133.49-9.999H853.525c-29 0-370 4-396 0Z';
  const pathTransform = 'scale(0.0005139987561, 0.0008543065594)';
  const fadeGradientId = `${fadeMaskId}-grad`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 1836 1053"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-0 w-0 overflow-hidden"
    >
      <defs>
        <clipPath id={clipId} clipPathUnits="objectBoundingBox">
          <path fill="currentColor" d={pathData} transform={pathTransform} />
        </clipPath>
        <linearGradient id={fadeGradientId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="white" stopOpacity="0.95" />
          <stop offset="85%" stopColor="white" stopOpacity="1" />
          <stop offset="100%" stopColor="white" stopOpacity="0.72" />
        </linearGradient>
        <mask id={fadeMaskId} maskContentUnits="objectBoundingBox">
          <path fill={`url(#${fadeGradientId})`} d={pathData} transform={pathTransform} />
        </mask>
      </defs>
    </svg>
  );
};
