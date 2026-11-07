"""CPU/memory sampling for the agent and its isolated native solver workers."""
from __future__ import annotations

import os
import time

import psutil

from .config import AgentOptions
from .storage import utc_now


class ResourceSampler:
    def __init__(self):
        self.process = psutil.Process()
        self.workers: dict[int, tuple[psutil.Process, float]] = {}
        self.finished_cpu = 0.0
        self.last_time = time.monotonic()
        self.last_cpu = self._cpu(self.process)
        self.cpu_percent = 0.0

    @staticmethod
    def _cpu(process: psutil.Process) -> float:
        times = process.cpu_times()
        return times.user + times.system

    def add_worker(self, pid: int) -> None:
        try:
            self.workers[pid] = psutil.Process(pid), 0.0
        except psutil.NoSuchProcess:
            pass

    def remove_worker(self, pid: int) -> None:
        worker = self.workers.pop(pid, None)
        if worker:
            process, cpu = worker
            try:
                cpu = max(cpu, self._cpu(process))
            except psutil.Error:
                pass
            self.finished_cpu += cpu

    def status(self, options: AgentOptions, allocations) -> dict:
        allocations = list(allocations)
        cores = max(1, os.cpu_count() or 1)
        try:
            cores = max(1, len(self.process.cpu_affinity()))
        except (AttributeError, psutil.Error):
            pass
        cpu = self._cpu(self.process) + self.finished_cpu
        memory = self.process.memory_info().rss
        for pid, (process, previous_cpu) in list(self.workers.items()):
            try:
                worker_cpu = max(previous_cpu, self._cpu(process))
                memory += process.memory_info().rss
                self.workers[pid] = process, worker_cpu
            except psutil.Error:
                worker_cpu = previous_cpu
            cpu += worker_cpu
        now = time.monotonic()
        elapsed = now - self.last_time
        if elapsed >= 0.1:
            self.cpu_percent = max(0, min(100, (cpu - self.last_cpu) / elapsed / cores * 100))
            self.last_time, self.last_cpu = now, cpu
        allocated_memory = sum(item["memoryLimitBytes"] for item in allocations)
        capacity = allocated_memory or options.memory_limit_bytes_per_job
        system_memory = psutil.virtual_memory()
        return {"maxConcurrentJobs": options.max_concurrent_jobs, "activeJobCount": len(allocations),
                "availableJobSlots": max(0, options.max_concurrent_jobs - len(allocations)), "jobSlotLimitingFactors": [],
                "logicalCpuCores": cores, "cpuCoresPerJob": options.cpu_cores_per_job,
                "allocatedCpuCores": sum(item["cpuCoreCount"] for item in allocations), "cpuUsagePercent": self.cpu_percent,
                "memoryLimitBytesPerJob": options.memory_limit_bytes_per_job, "allocatedMemoryBytes": allocated_memory,
                "totalMemoryBytes": system_memory.total, "memoryLoadBytes": system_memory.total - system_memory.available,
                "processWorkingSetBytes": memory, "memoryUsagePercent": max(0, min(100, memory * 100 / capacity)),
                "collectedAt": utc_now()}
