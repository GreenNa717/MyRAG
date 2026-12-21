"""堆优化 Dijkstra 最短路实现。

对应技术报告 3.2 节描述的三条要点：惰性删除、邻接表、提前终止。
"""

import heapq


def dijkstra_heap(graph, start, target=None):
    """求 start 到各点的最短距离。

    graph: dict[node, list[(neighbor, weight)]]
    target: 给定终点时，弹出终点即提前返回。

    返回 (dist, prev)：
        dist[node] 为最短距离，prev[node] 为最短路径上的前驱节点。
    """
    dist = {start: 0.0}
    prev = {}
    heap = [(0.0, start)]
    visited = set()

    while heap:
        d, node = heapq.heappop(heap)
        if node in visited:
            continue          # 惰性删除：跳过已被更短路径取代的旧条目
        visited.add(node)

        if target is not None and node == target:
            break             # 提前终止，不再遍历全图

        for nxt, weight in graph.get(node, ()):
            nd = d + weight
            if nd < dist.get(nxt, float("inf")):
                dist[nxt] = nd
                prev[nxt] = node
                heapq.heappush(heap, (nd, nxt))

    return dist, prev


def build_path(prev, start, target):
    """由前驱表还原最短路径，节点不可达时返回空列表。"""
    if target not in prev and target != start:
        return []
    path = [target]
    while path[-1] != start:
        path.append(prev[path[-1]])
    return list(reversed(path))
