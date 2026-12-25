import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams, type LinkProps } from 'react-router';
import type { Launch } from './LaunchChecklist';
import type { Opening } from './openings';

export function usePurchasePages(project?: Launch | Opening | null) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const request = project && 'id' in project ? project.id : null;
  const cycle = String(project?.cycle ?? 0);
  // A stale link must never open the same catalogue for a different point or launch.
  const matches = project && (request ? params.get('opening') === request :
    params.get('opening') === 'legacy' && params.get('cycle') === cycle);
  const category = matches ? params.get('category') : null;
  const product = category ? params.get('product') : null;
  const level = product ? 2 : category ? 1 : 0;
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
      document.getElementById('purchase-back')?.focus({preventScroll:true});
    } else {
      document.getElementById('purchase-categories')?.scrollIntoView({block:'center'});
    }
  }, [level,location.key]);

  function link(id:string): LinkProps {
    const next = new URLSearchParams(params);
    next.set('opening',request ?? 'legacy');
    if (!request) next.set('cycle',cycle);
    if (!category) next.delete('product');
    next.set(category ? 'product' : 'category',id);
    return {
      id:'purchase-' + id, to:'?' + next, state:{purchaseParent:true},
      onClick:event => {
        positions.current.set(location.key,{
          id:event.currentTarget.id, top:document.getElementById('main')?.scrollTop ?? 0, page:window.scrollY,
        });
      },
    };
  }

  function back() {
    if (location.state?.purchaseParent) return navigate(-1);
    // A copied link may be the first entry in this tab.
    const parent = new URLSearchParams(params);
    parent.delete(product ? 'product' : 'category');
    setParams(parent,{replace:true});
  }
  return {category,product,link,back};
}

export type PurchasePages = ReturnType<typeof usePurchasePages>;
