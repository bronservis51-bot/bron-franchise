import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams, type LinkProps } from 'react-router';
import type { Launch } from './LaunchChecklist';
import type { Opening } from './openings';
import { deadlineKeys } from './OpeningPlan';

export const steps = ['start', ...deadlineKeys, 'finish'] as const;
type Step = typeof steps[number];

export function useOpeningPages(project?: Launch | Opening | null) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const request = project && 'id' in project ? project.id : null;
  const cycle = String(project?.cycle ?? 0);
  // A stale link must never open the same catalogue for a different point or launch.
  const matches = request ? params.get('opening') === request :
    params.get('opening') === 'legacy' && params.get('cycle') === cycle;
  // Older direct links to purchases had only a category.
  const selected = params.get('step') ?? (params.has('category') ? 'purchase' : null);
  const step = matches ? steps.find(key => key === selected) : undefined;
  const category = project && step === 'purchase' ? params.get('category') : null;
  const product = category || (project && step === 'island') ? params.get('product') : null;
  const level = Number(!!step) + Number(!!category) + Number(!!product);
  const positions = useRef(new Map<string,{id:string; top:number; page:number}>());
  const previous = useRef(level);

  useLayoutEffect(() => {
    const returning = previous.current > level;
    previous.current = level;
    if (!level && !returning) return;
    const main = document.getElementById('main');
    const saved = returning && positions.current.get(location.key);
    const target = saved && document.getElementById(saved.id);
    if (target) {
      target.focus({preventScroll:true});
      if (main) main.scrollTop = saved.top;
      window.scrollTo(0,saved.page);
    } else if (level) {
      if (main) main.scrollTop = 0;
      window.scrollTo(0,0);
      document.getElementById('opening-back')?.focus({preventScroll:true});
    } else {
      document.querySelector('.launch-path')?.scrollIntoView({block:'nearest'});
    }
  }, [level,location.key]);

  function child(field:'step'|'category'|'product',id:string): LinkProps {
    const next = new URLSearchParams(params);
    next.set('opening',request ?? 'legacy');
    if (!request) next.set('cycle',cycle);
    if (field === 'step' || step === 'island') next.delete('category');
    if (field !== 'product') next.delete('product');
    next.set(field,id);
    return {
      id:'opening-' + field + '-' + id, to:'?' + next, state:{openingParent:true},
      onClick:event => {
        positions.current.set(location.key,{
          id:event.currentTarget.id, top:document.getElementById('main')?.scrollTop ?? 0, page:window.scrollY,
        });
      },
    };
  }

  function back() {
    if (location.state?.openingParent) return navigate(-1);
    // A copied link may be the first entry in this tab.
    const parent = new URLSearchParams(params);
    if (product) parent.delete('product');
    else if (category) {
      parent.delete('category');
      parent.set('step','purchase');
    } else {
      parent.delete('step');
      parent.delete('category');
      parent.delete('product');
    }
    setParams(parent,{replace:true});
  }
  return {step,category,product,back,
    stepLink:(id:Step) => child('step',id),
    link:(id:string) => child(category || step === 'island' ? 'product' : 'category',id),
  };
}

export type OpeningPages = ReturnType<typeof useOpeningPages>;
