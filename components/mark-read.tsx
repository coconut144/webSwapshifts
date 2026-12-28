'use client';
import { useEffect } from 'react';
import { api } from '@/lib/client';
export function MarkRead() { useEffect(() => { api('me/notifications/read').catch(() => {}); }, []); return null; }
