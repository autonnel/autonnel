import React from 'react';
import { Check } from 'lucide-react';
import type { TextFieldValue } from './TextField';
import { getTextContent, getTextStyle, scaledFontSize } from './TextField';

export type TitleIconType = 'none' | 'checkmark' | 'shipping' | 'address' | 'payment' | 'cart' | 'clipboard' | 'lock' | 'star' | 'user' | 'gift' | 'tag';

export interface SectionTitleProps {
  title: string | TextFieldValue;
  titleIcon?: TitleIconType;
  check?: boolean;
  fontSize?: number;
  fontWeight?: number;
  color?: string;
  gap?: number;
  marginBottom?: number;
  as?: 'div' | 'h3' | 'h2' | 'span';
}

export function SectionTitle({
  title,
  check = false,
  fontSize = 16,
  fontWeight = 700,
  color = '#1a1a1a',
  gap = 8,
  marginBottom = 20,
  as: Tag = 'div',
}: SectionTitleProps) {
  const text = getTextContent(title);
  if (!text) return null;

  const style = getTextStyle(title, { color, fontSize });
  const resolvedFontSize = style.fontSize || scaledFontSize(fontSize);

  return (
    <Tag
      data-autonnel-puck="section-title"
      style={{
        alignItems: 'center',
        color: style.color || color,
        display: 'flex',
        fontSize: resolvedFontSize,
        fontWeight,
        gap,
        marginBottom,
      }}
    >
      {check && (
        <span
          aria-hidden
          style={{
            alignItems: 'center',
            background: '#1e3a5f',
            borderRadius: 4,
            color: '#ffffff',
            display: 'inline-flex',
            flexShrink: 0,
            height: 22,
            justifyContent: 'center',
            width: 22,
          }}
        >
          <Check size={15} strokeWidth={3.5} />
        </span>
      )}
      <span>{text}</span>
    </Tag>
  );
}

export const titleCheckField = {
  type: 'radio' as const,
  label: 'Title Check Mark',
  options: [
    { label: 'Show', value: true },
    { label: 'Hide', value: false },
  ],
};

export default SectionTitle;
