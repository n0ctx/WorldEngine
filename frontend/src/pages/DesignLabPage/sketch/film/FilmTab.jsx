/* 出样「电影」：书架 → 进入世界 → 开始写。读取真实世界做预览，全程只读；故事内容是示例。 */
import { useState } from 'react';
import Button from '../../../../components/ui/Button.jsx';
import FilmStage from './FilmStage.jsx';

export default function FilmTab({ startFilm = false }) {
  const [open, setOpen] = useState(startFilm);
  return (
    <section className="we-sketch-film-intro">
      <h2>一条完整的路：书架、进入世界、开始写</h2>
      <p>用的是你自己的世界和封面，只读取，不修改。正文是示例，不调用模型。样片有自己的颜色，上面的主题和动效切换对它不起作用。</p>
      <Button onClick={() => setOpen(true)}>放映样片</Button>
      {open && <FilmStage onExit={() => setOpen(false)} />}
    </section>
  );
}
