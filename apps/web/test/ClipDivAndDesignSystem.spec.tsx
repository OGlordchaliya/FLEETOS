import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/login/page';
import { ClipDiv, Skiper66 } from '@/components/ui/ClipDiv';
import { cn } from '@/lib/utils';

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => {
    const cleanProps = { ...props };
    delete cleanProps.fill;
    delete cleanProps.unoptimized;
    delete cleanProps.priority;
    return React.createElement('img', cleanProps);
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/login',
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    login: vi.fn(),
  }),
}));

describe('Skiper66, ClipDiv & Editorial Design System', () => {
  afterEach(() => {
    cleanup();
  });

  it('cn() combines valid class tokens cleanly and ignores falsy entries', () => {
    expect(cn('bg-[#f5f4f3]', false, null, undefined, ['text-red-500', 'font-cal-sans'])).toBe(
      'bg-[#f5f4f3] text-red-500 font-cal-sans',
    );
  });

  it('Skiper66 renders on #f5f4f3 canvas with /skiperv1/common/img_p11.png and font-cal-sans red heading', () => {
    const { container } = render(<Skiper66 />);

    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('bg-[#f5f4f3]');

    const heading = screen.getByRole('heading', { name: /Hover Me/i });
    expect(heading.className).toContain('font-cal-sans');
    expect(heading.className).toContain('text-red-500');

    const img = container.querySelector('img') as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute('src')).toBe('/skiperv1/common/img_p11.png');
    expect(img.className).toContain('group-hover:scale-110');
    expect(img.className).toContain('duration-400');
  });

  it('ClipDiv assigns unique non-colliding clipPath IDs per instance and supports mask mode + interactive children', () => {
    const onAction = vi.fn();
    const { container } = render(
      <div>
        <ClipDiv imgSrc="/skiperv1/common/img_p11.png">
          <button type="button" onClick={onAction}>
            Inspect Fleet
          </button>
        </ClipDiv>
        <ClipDiv imgSrc="/skiperv1/common/img_p11.png" maskMode="mask">
          <span>Soft Mask Showcase</span>
        </ClipDiv>
      </div>,
    );

    const clipPaths = Array.from(container.querySelectorAll('clipPath'));
    expect(clipPaths).toHaveLength(2);
    expect(clipPaths[0]!.id).not.toBe(clipPaths[1]!.id);
    expect(clipPaths[0]!.getAttribute('clipPathUnits')).toBe('objectBoundingBox');

    const maskedContainers = Array.from(container.querySelectorAll('div.group'));
    expect(maskedContainers).toHaveLength(2);
    expect((maskedContainers[0] as HTMLElement).style.clipPath).toContain(clipPaths[0]!.id);

    const masks = Array.from(container.querySelectorAll('mask'));
    expect(masks).toHaveLength(2);
    expect((maskedContainers[1] as HTMLElement).style.maskImage).toContain(masks[1]!.id);

    const svgs = Array.from(container.querySelectorAll('svg'));
    for (const svg of svgs) {
      expect(svg.className.baseVal).toContain('pointer-events-none');
    }

    fireEvent.click(screen.getByRole('button', { name: 'Inspect Fleet' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('LoginPage renders #f5f4f3 showcase layout with ClipDiv and preserves accessible credential form', () => {
    const { container } = render(<LoginPage />);

    expect((container.firstElementChild as HTMLElement).className).toContain('bg-[#f5f4f3]');
    expect(container.querySelector('clipPath')).toBeTruthy();
    expect(screen.getByLabelText('Work Email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy();
  });
});
