"""Local-only Semantic Router 1.3.1 adapter. No project or cloud LLM."""
import json
import os
import sys
import time
import resource
import importlib.metadata as md
from pathlib import Path

def main():
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    model_cache = sys.argv[2]
    import_start = time.perf_counter()
    from semantic_router import IndexedRouter, Route
    from semantic_router.encoders import FastEmbedEncoder
    from fastembed import TextEmbedding
    model = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
    supported = {m["model"] for m in TextEmbedding.list_supported_models()}
    if model not in supported:
        raise RuntimeError("Pinned multilingual model is unavailable in installed FastEmbed")
    encoder = FastEmbedEncoder(name=model, cache_dir=model_cache, threads=2)
    routes = [Route(name=r["id"], utterances=[r["name"]+" "+r["summary"], *r["utterances"]]) for r in data["catalog"]]
    router = IndexedRouter(encoder=encoder, routes=routes)
    init_ms = (time.perf_counter()-import_start)*1000
    start = time.perf_counter()
    cal = data["calibration"]
    fit = router.fit(X=[r["prompt"] for r in cal], y=[None if r["expected"]=="abstain" else r["expected"] for r in cal])
    router.confidence_threshold = 0.5
    calibration_ms = (time.perf_counter()-start)*1000
    # A separate, non-test warmup. No test threshold tuning.
    router("Find the declaration of calculateTotal.")
    start_cpu = time.process_time()
    start = time.perf_counter()
    predictions = []
    for row in data["test"]:
        t = time.perf_counter()
        choice = router(row["prompt"])
        prediction = choice.name or "abstain"
        confidence = getattr(choice,"confidence",None)
        predictions.append({"id":row["id"],"predicted":prediction,"ms":(time.perf_counter()-t)*1000,"confidence":None if confidence is None else float(confidence)})
    eval_ms = (time.perf_counter()-start)*1000
    cpu_ms = (time.process_time()-start_cpu)*1000
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS returns bytes, Linux returns KiB.
    rss_bytes = rss if sys.platform=="darwin" else rss*1024
    result = {"engine":"semantic-router","version":md.version("semantic-router"),"fastembedVersion":md.version("fastembed"),"onnxruntimeVersion":md.version("onnxruntime"),"model":model,"threads":2,"confidenceThreshold":0.5,"calibrationCount":len(cal),"initializeMs":init_ms,"calibrationMs":calibration_ms,"evaluationMs":eval_ms,"evaluationCpuMs":cpu_ms,"peakProcessRssBytes":rss_bytes,"predictions":predictions,"dependencies":sorted([f"{d.metadata['Name']}=={d.version}" for d in md.distributions() if d.metadata["Name"]])}
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))

if __name__=="__main__":
    main()
