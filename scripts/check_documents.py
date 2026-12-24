"""文档回归。复用临时 PostgreSQL 集群，设置 MYRAG_OCR_FONT 为中文字体路径可跑真实 Tesseract。"""

from __future__ import annotations

import io
import os
import subprocess
import uuid
import zipfile
from contextlib import nullcontext
from pathlib import Path
from time import perf_counter
from unittest.mock import patch

from check_chat import ask, run, seed


def check_streams(root: Path) -> None:
    """每个检查点重新开流，校验编码、标题、跨段长行以及相同位置的恢复成本。"""
    from app.services.parsers import iter_units

    text = '# 第一章\r\n' + '中' * 23000 + '\r\n\r\n## 第二章\r\n段落\r\n## 第三章\r\n末行'
    for encoding in ('utf-8', 'gb18030'):
        data = text.encode(encoding)
        units = list(iter_units('doc.md', data))
        for prev, unit in zip(units, units[1:]):
            assert next(iter_units('doc.md', data, start_index=unit.index, text_cursor=prev.text_cursor)) == unit
        assert units[-1].section == '第三章' and units[-1].line_end == 7
        assert sum(u.text.count('中') for u in units) == 23000

    path = root / 'large.md'
    with path.open('wb') as stream:
        line = ('文档续跑样本' * 100 + '\r\n').encode()
        for i in range(10000):
            stream.write(f'# Section {i}\r\n'.encode() + line)
    for unit in iter_units(path.name, path):
        if unit.index == 9000:
            saved = unit.text_cursor
    assert unit.index == 10000
    start = perf_counter()
    sequential = next(iter_units(path.name, path, start_index=9001))
    middle = perf_counter()
    resumed = next(iter_units(path.name, path, start_index=9001, text_cursor=saved))
    elapsed = perf_counter() - middle
    assert sequential == resumed and resumed.line_start == 18001
    print(f'{path.stat().st_size / 2**20:.2f} MiB，10000 节，恢复第 9001 节：'
          f'顺序跳过 {(middle - start)*1000:.2f} ms，游标 {elapsed*1000:.2f} ms')

    office = io.BytesIO()
    with zipfile.ZipFile(office, 'w') as archive:
        rows = ''.join(f'<tr><tc><p><t>记录 {n}</t></p></tc></tr>' for n in range(2000))
        archive.writestr('word/document.xml', f'<body><p><pStyle val="Heading1"/><t>表格</t></p><tbl>{rows}</tbl></body>')
        for n in (1, 3):
            archive.writestr(f'ppt/slides/slide{n}.xml', f'<t>主文{n}</t>')
            archive.writestr(f'ppt/notesSlides/notesSlide{n}.xml', f'<t>备注{n}</t>')
    units = list(iter_units('doc.docx', office))
    assert '\n'.join(u.text for u in units).splitlines()[1:] == [f'记录 {n}' for n in range(2000)]
    assert '备注3' in next(iter_units('doc.pptx', office, start_index=2)).text
    html = b'<head><title>skip</title></head><p>Title</p><script>hidden()</script><div>Path: /news</div>'
    page = next(iter_units('api.html', html))
    assert page.text == 'Title\nPath: /news' and page.line_start is None
    source = b'<div id="app"></div>\n<script src="app.js"></script>'
    page = next(iter_units('index.html', source))
    assert page.text == source.decode() and page.line_start == 1 and page.chunk_level == 'html_source'
    from PIL import Image
    from app.core.config import settings
    from app.services.parsers import DocumentParseError
    legacy = bytes.fromhex('D0CF11E0A1B11AE1') + 'WordDocument'.encode('utf-16-le')

    def extract(cmd, **options):
        assert cmd[-1] == '-' and options['input'] == legacy
        options['stdout'].write(('一、培养目标\n段落一\n二、学制\n段落二').encode())

    with patch.object(settings, 'tika_jar', 'fixture.jar'), patch('subprocess.run', side_effect=extract) as java:
        first, last = iter_units('legacy.docx', legacy)
        assert first.line_start is None and last.text_cursor['engine'] == 'tika-word'
        assert next(iter_units('old.doc', legacy, start_index=2, text_cursor=first.text_cursor)) == last
        for data in (b'bad', legacy + 'EncryptedPackage'.encode('utf-16-le')):
            try:
                list(iter_units('invalid.docx', data))
            except DocumentParseError:
                continue
            raise AssertionError('无效或加密文件未被拒绝')
        assert java.call_count == 2
    image = io.BytesIO()
    Image.new('RGB', (300, 100), 'white').save(image, format='PNG')
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w') as z:
        for part, target in [('word/document.xml', 'media/a.png'), ('ppt/slides/slide1.xml', '../media/a.png')]:
            folder, name = part.rsplit('/', 1)
            z.writestr(part, '<body><blip embed="r1"/><blip embed="r2"/></body>')
            z.writestr(f'{folder}/_rels/{name}.rels', f'<Relationships><Rel Id="r1" Type="a/image" Target="{target}"/>'
                       f'<Rel Id="r2" Type="a/image" TargetMode="External" Target="{target}"/></Relationships>')
            z.writestr(part.split('/')[0] + '/media/a.png', image.getvalue())
    with patch.object(settings, 'ocr_enabled', True), patch('app.services.parsers.ocr_image', return_value='课件原文') as ocr:
        for name in ('image.docx', 'image.pptx'):
            unit, = iter_units(name, archive)
            assert unit.ocr_used and unit.text == '课件原文'
        assert ocr.call_count == 2
    gif = io.BytesIO()
    frames = [Image.new('L', (40, 20), shade) for shade in (255, 210, 150, 80, 0)]
    frames[0].save(gif, 'GIF', save_all=True, append_images=frames[1:])
    slides = io.BytesIO()
    with zipfile.ZipFile(slides, 'w') as z:
        z.writestr('ppt/slides/slide1.xml', '<body><blip embed="img"/></body>')
        z.writestr('ppt/slides/_rels/slide1.xml.rels',
                   '<Relationships><Rel Id="img" Type="a/image" Target="../media/a.gif"/></Relationships>')
        z.writestr('ppt/media/a.gif', gif.getvalue())
    for target, expected in [(0, [0]), (2, [0, 2]), (4, [0, 2, 4]), (None, [0, 2, 4])]:
        visited = []

        def recognize(frame):
            visited.append(frame.tell())
            return '画面文字' if frame.tell() == target else ''

        with patch.object(settings, 'ocr_enabled', True), patch('app.services.parsers._recognize_image', recognize):
            unit, = iter_units('animation.pptx', slides)
            assert visited == expected and unit.ocr_used == (target is not None)
            assert unit.status == ('OK' if target is not None else 'OCR_NEEDED')
    print('通过：离线网页正文、工程模板源码和仅含嵌图的 Word、PPT 识别')
    print('通过：双编码、CRLF、长行、DOCX 两千行表格和 PPTX 备注')


async def check_versions(session, root, reader, admin, source_id):
    """使用真实扫描、投递、批准与索引队列，验证失败回退和跨来源可见性。"""
    from fastapi import HTTPException, UploadFile
    from sqlalchemy import select

    from app.api import files, projects, reviews
    from app.models.entities import DataSource, FileAsset, ReviewTask
    from app.services import ingest, retrieval, scan_queue

    source = await session.get(DataSource, source_id)
    # 本回归验证人工审核台的版本链、上传接入与 OCR 补页，显式切到人工审核入库分支
    source.require_review = True
    web_source = await session.scalar(select(DataSource).where(DataSource.kind == 'upload'))
    if web_source is not None:
        web_source.require_review = True
    await session.commit()
    first = await session.scalar(select(FileAsset).where(FileAsset.file_name == '设计说明.md'))
    pid, original = first.project_id, str(first.id)
    path = root / 'data' / first.relative_path
    linked = (await files.list_file_links(first.id, reader, session))['links']
    assert {item['file_name'] for item in linked} == {'detect.py'}
    target = next(item for item in linked if item['line'] == 12 and '0.35' in item['excerpt'])
    reverse = await files.preview_chunk(uuid.UUID(target['chunk_id']), reader, session)
    assert any(item['line'] == 11 and '关键结论' in item['section'] for item in reverse['related_files'])

    async def approve_version(content: str):
        path.write_text(content, encoding='utf-8')
        batches = (await scan_queue.execute_scan(session, source, admin.id))['created']
        rid = await session.scalar(select(ReviewTask.id).where(ReviewTask.batch_id == uuid.UUID(batches[0]['batch_id'])))
        result = await reviews.approve_review(rid, reviews.ApproveRequest(project_id=pid), admin, session)
        return result['approved_file_ids'][0]

    async def current(expected: str):
        scope = retrieval.SearchFilters(project_ids=[str(pid)], doc_types=[first.doc_type])
        for search in (retrieval.keyword_search, retrieval.vector_search):
            hits = await search(session, '置信度阈值', scope, 10)
            assert {h.file_id for h in hits} == {expected}, (search.__name__, hits)

    second = await approve_version('   \n\n')
    await current(original)
    await ingest.process_pending_jobs(8)
    await current(original)
    detail = await projects.get_project(pid, reader, session)
    item = next(f for f in detail['files'] if f['id'] == second)
    assert item['index_status'] == 'FAILED' and item['active_version'] == 1 and item['related_files']
    third = await approve_version('# 参数\n置信度阈值取 0.72，调用 calibrate_score 校准。\n')
    await ingest.process_pending_jobs(8)
    await current(third)
    history = await files.list_file_versions(first.id, reader, session)
    versions = history['versions']
    assert history['active_id'] == third and [v['version_no'] for v in versions] == [3, 2, 1]
    assert [v['parent_file_id'] for v in versions] == [second, original, None] and versions[0]['lines'] == 2
    old = await files.preview_chunk(uuid.UUID(versions[-1]['chunk_id']), reader, session)
    assert old['version_no'] == 1 and not old['related_files']
    assert not (await files.list_file_links(first.id, reader, session))['links']
    assert not (await files.list_file_links(uuid.UUID(third), reader, session))['links']
    assert not (await scan_queue.execute_scan(session, source, admin.id))['created']
    detail = await projects.get_project(pid, reader, session)
    assert len([f for f in detail['files'] if f['relative_path'] == first.relative_path]) == 1
    _, answer, refs = await ask(reader, '置信度阈值是多少？', project_ids=[pid], doc_types=[first.doc_type])
    assert '0.72' in answer and refs and all(r['chunk_id'] == versions[0]['chunk_id'] for r in refs), answer
    print('通过：同路径三次审批、处理中与失败回退、关键词/向量/问答换版、历史预览和同内容去重')

    name = 'calibrate.py'
    result = await files.upload_files([UploadFile(io.BytesIO(b'def calibrate_score(x):\n    return x\n'), filename=name)],
                                      '', reader, session)
    request = reviews.ApproveRequest(project_id=pid)
    upload = await reviews.approve_review(uuid.UUID(result['review_id']), request, admin, session)
    data = b'def calibrate_score(x):\n    return x * 2\n'
    meta = await files.init_chunked_upload(files.UploadInitRequest(file_name=name, file_size=len(data)), reader)
    uid = uuid.UUID(meta['upload_id'])

    class Part:
        async def stream(self):
            yield data[offset:offset + 8]

    for offset in range(0, len(data), 8):
        await files.upload_chunk(uid, offset // 8, Part(), reader, None)
    result = await files.complete_chunked_upload(uid, files.UploadCompleteRequest(total_chunks=(len(data)+7)//8), reader, session)
    upload2 = await reviews.approve_review(uuid.UUID(result['review_id']), request, admin, session)
    await ingest.process_pending_jobs(10)
    code_id = uuid.UUID(upload2['approved_file_ids'][0])
    chain = (await files.list_file_versions(code_id, reader, session))['versions']
    assert len(chain) == 2 and chain[0]['parent_file_id'] == upload['approved_file_ids'][0]
    assert chain[0]['file_name'] == name and chain[0]['uploader'] == 'Reader'
    links = (await files.list_file_links(uuid.UUID(third), reader, session))['links']
    assert any(link['id'] == str(code_id) and link['symbol'] == 'calibrate_score' for link in links), links
    web = await session.get(DataSource, (await session.get(FileAsset, code_id)).source_id)
    web.visibility = 'restricted'
    await session.commit()
    detail = await projects.get_project(pid, reader, session)
    assert name not in str(detail['files'])
    assert not (await files.list_file_links(uuid.UUID(third), reader, session))['links']
    assert not (await files.preview_chunk(uuid.UUID(versions[0]['chunk_id']), reader, session))['related_files']
    try:
        await files.list_file_versions(code_id, reader, session)
    except HTTPException as exc:
        assert exc.status_code == 403
    else:
        raise AssertionError('已撤权的文件仍可查看履历')
    web.visibility = 'public'
    await session.commit()
    assert (await files.list_file_links(code_id, reader, session))['links']
    print('通过：报告与源码双向定位、普通上传接续分片上传、撤权与恢复')
    return pid


def mixed_pdf(font: str | None) -> bytes:
    """原生文字、扫描文字、无内容页和纯白扫描图。"""
    import pymupdf
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new('RGB', (1500, 360), 'white')
    draw = ImageDraw.Draw(image)
    if font:
        face = ImageFont.truetype(font, 76)
        draw.text((72, 65), '智能知识库 测试报告', font=face, fill='black')
        draw.text((72, 175), '平均耗时 128 ms', font=face, fill='black')
    else:
        draw.text((72, 65), '128 ms', fill='black')
    buf = io.BytesIO()
    image.save(buf, 'PNG')
    with pymupdf.open() as doc:
        doc.new_page().insert_text((25, 50), 'Native searchable text')
        page = doc.new_page(width=540, height=150)
        page.insert_image(page.rect, stream=buf.getvalue())
        doc.new_page()
        white = io.BytesIO()
        Image.new('L', (100, 100), 255).save(white, 'PNG')
        page = doc.new_page(width=100, height=100)
        page.insert_image(page.rect, stream=white.getvalue())
        return doc.tobytes()


async def check_ocr(session, reader, admin):
    """只修复缺页。引擎失败和成功重试均不得替换原生文字的引用。"""
    from fastapi import UploadFile
    from PIL import Image
    from sqlalchemy import select

    from app.api import files, projects, reviews
    from app.core.config import settings
    from app.models.entities import DocumentChunk, DocumentPage, FileAsset
    from app.services import ingest, parsers
    from app.services.classify import should_skip_file

    font = os.getenv('MYRAG_OCR_FONT')
    settings.ocr_enabled = False
    assert should_skip_file(Path('page.tiff'), 100)
    raw = mixed_pdf(font)
    result = await files.upload_files([UploadFile(io.BytesIO(raw), filename='扫描报告.pdf')], '', reader, session)
    approved = await reviews.approve_review(uuid.UUID(result['review_id']), reviews.ApproveRequest(), admin, session)
    pid, fid = uuid.UUID(approved['project_id']), uuid.UUID(approved['approved_file_ids'][0])
    settings.index_units_per_claim = 1
    await ingest.process_pending_jobs(8)
    file = await session.get(FileAsset, fid)
    pages = select(DocumentPage.status).where(DocumentPage.file_id == fid).order_by(DocumentPage.unit_no)
    chunks = select(DocumentChunk.id).where(DocumentChunk.file_id == fid).order_by(DocumentChunk.chunk_index)
    assert (await session.scalars(pages)).all() == ['OK', 'OCR_NEEDED', 'EMPTY', 'OCR_NEEDED']
    original = (await session.scalars(chunks)).one()
    settings.ocr_enabled = True
    for fail in (True, False):
        if fail:
            context = patch('app.services.ocr.subprocess.run', side_effect=subprocess.TimeoutExpired('ocr', 1))
        elif font:
            context = nullcontext()
        else:
            context = patch.object(parsers, 'ocr_image', return_value='智能知识库 测试报告\n平均耗时 128 ms')
        with context:
            assert (await projects.reindex_project(pid, admin, session))['queued'] == 1
            await ingest.process_pending_jobs(6)
        await session.refresh(file)
        assert file.index_status == 'READY' and file.ocr_needed == int(fail), file.error_msg
        ids = (await session.scalars(chunks)).all()
        assert ids[0] == original and len(ids) == 2 - int(fail)
        if fail:
            assert '超时' in file.error_msg
            assert (await session.scalars(pages)).all() == ['OK', 'OCR_NEEDED', 'EMPTY', 'EMPTY']
            assert not file.content_metrics['ocr_success_units']
    assert file.content_metrics['ocr_success_units'] == 1 and 'tesseract' in file.parse_engine
    assert (await session.scalars(pages)).all() == ['OK', 'OK', 'EMPTY', 'EMPTY']
    _, answer, refs = await ask(reader, '平均耗时是多少？', project_ids=[pid])
    assert '128' in answer and refs[0]['page_num'] == 2 and refs[0]['chunk_id'] == str(ids[1]), (answer, refs)
    print('通过：混合 PDF 跨轮转补页、超时保留旧引用、问答引用第 2 页', '真实 Tesseract' if font else '模拟 OCR', answer)
    tiff = io.BytesIO()
    image = Image.new('L', (20, 20))
    image.save(tiff, 'TIFF', save_all=True, append_images=[image.copy()])
    with patch.object(parsers, 'ocr_image', side_effect=['a', 'b']):
        assert [(u.page_no, u.text) for u in parsers.iter_units('scan.tif', tiff)] == [(1, 'a'), (2, 'b')]
    with patch.object(settings, 'ocr_max_pixels', 10):
        assert all(u.status == 'OCR_NEEDED' and '像素限制' in u.error for u in parsers.iter_units('scan.tif', tiff))
    # 单个超长 OCR 页也应在内层按分块数拆批，使用实际写库逻辑记录每次模型请求。
    png = io.BytesIO()
    image.save(png, 'PNG')
    result = await files.upload_files([UploadFile(io.BytesIO(png.getvalue()), filename='长页.png')], '', reader, session)
    approved = await reviews.approve_review(uuid.UUID(result['review_id']), reviews.ApproveRequest(project_id=pid), admin, session)
    with patch.object(settings, 'index_embed_batch', 3), patch.object(parsers, 'ocr_image', return_value='长' * (ingest.CHUNK_TARGET * 11)), \
            patch.object(ingest, 'embed_texts', wraps=ingest.embed_texts) as embed:
        await ingest.process_pending_jobs(6)
    batches = [len(call.args[1]) for call in embed.await_args_list]
    assert batches == [3, 3, 3, 2], batches
    assert (await session.get(FileAsset, uuid.UUID(approved['approved_file_ids'][0]))).chunks_count == 11
    print('通过：多帧 TIFF、超像素限制和单页向量分批', batches)


async def checks(root: Path, port: int) -> None:
    from app.core.config import settings
    from app.core.db import AsyncSessionLocal, engine
    from app.services.sources.registry import dispose_all

    assert engine.url.port == port and settings.nas_root_path == root / 'data'
    assert settings.upload_root_path.parent == settings.temp_root_path.parent == root
    try:
        check_streams(root)
        reader, admin, source_id = await seed(root, port)
        async with AsyncSessionLocal() as session:
            await check_versions(session, root, reader, admin, source_id)
            await check_ocr(session, reader, admin)
    finally:
        await dispose_all()
        await engine.dispose()


if __name__ == '__main__':
    run(checks)
